import type { ScheduleRun, When } from "./schedules";

// Scheduled's words and the small formatting that picks them, for both apps; the schedules and their times are Rust's (schedules.ts).

export const SCHEDULE_WORDS = {
  title: "Scheduled",
  new: "New schedule",
  edit: "Edit schedule",
  none: "Nothing scheduled",
  noneLine: "Give an agent a prompt and a time. It starts a new chat each run.",
  noSchedules: "No schedules yet",
  paused: "Paused",
  on: "On",
  runNow: "Run now",
  more: "More",
  editItem: "Edit",
  delete: "Delete",
  deleteTitle: "Delete this schedule?",
  /** After the schedule's name, in quotes. */
  deleted: "stops running. The chats it started stay.",
  runs: "Runs",
  noRuns: "No runs yet. Each run starts a new chat.",
  chatGone: "Its chat was deleted",
  foot: "Runs while Brigadier is open or in the menu bar. A run missed while the computer slept runs once when it wakes.",
  name: "Name",
  named: "Named from the prompt if left empty",
  when: "When",
  often: "How often",
  time: "Time",
  date: "Date",
  minute: "Minute",
  days: "Days",
  noCheckout: "No checkout",
  noCheckoutTip: "Each run works in an empty folder of its own, with no copy of the project.",
  /** Under Home's when: where its runs work, as the picker beside it speaks of the chat's. */
  from: (branch: string) => `Each run works in a new copy of ${branch}.`,
  /** The form's line on Ask. */
  asks: "On Ask, a run stops at its first edit or command and waits for you.",
  /** The raised hand on a schedule. */
  waits: "A run is waiting for you",
  schedule: "Schedule",
  save: "Save",
  view: "View",
  /** The prompt is needed before the schedule can be made. */
  prompt: "Write what each run should do first.",
  /** Rust refuses a start that carries files: said as soon as one is added, before Save. */
  files: "A scheduled chat can't carry attached files. Remove them to save it.",
  scheduled: (first: string | null) => (first ? `Scheduled. First run ${first}.` : "Scheduled."),
  failed: (error: string) => `Couldn't change the schedule: ${error}`,
  loadFailed: "Couldn't load the schedules.",
  pickMinute: "Pick a minute from 0 to 59.",
  pickTime: "Pick a time as HH:MM.",
  retry: "Try again",
  dismiss: "Dismiss",
  offline: "Reconnecting…",
};

export const OFTEN: { value: When["kind"]; label: string }[] = [
  { value: "once", label: "Once" },
  { value: "hourly", label: "Hourly" },
  { value: "daily", label: "Daily" },
  { value: "weekdays", label: "Weekdays" },
  { value: "weekly", label: "Weekly" },
];

/** The days as a week is read, Monday first: each one's number in `days` (0 is Sunday), its letter and its name. */
export const DAYS = [1, 2, 3, 4, 5, 6, 0].map((day) => ({ day, letter: "SMTWTFS"[day]!, name: ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"][day]! }));

/** Three to start from, while there are none: each opens the form with its prompt and time. */
export const SCHEDULE_STARTERS: { name: string; line: string; prompt: string; when: When }[] = [
  { name: "Morning summary", line: "Every morning, what changed since yesterday", prompt: "Sum up what changed on the main branch since yesterday, in a few lines.", when: { kind: "daily", time: "09:00" } },
  { name: "Triage issues", line: "On weekdays, label new issues", prompt: "Look at the issues opened since the last run. Label each one, link duplicates, and list anything urgent at the top.", when: { kind: "weekdays", time: "09:00" } },
  { name: "Update dependencies", line: "Every Monday, open a pull request", prompt: "Update the dependencies, run the build, and open a pull request if it passes.", when: { kind: "weekly", days: [1], time: "08:00" } },
];

const pad = (n: number) => String(n).padStart(2, "0");
const clock = (at: Date) => `${pad(at.getHours())}:${pad(at.getMinutes())}`;
const startOfDay = (at: number) => new Date(at).setHours(0, 0, 0, 0);
const dayDiff = (at: number, now: number) => Math.round((startOfDay(at) - startOfDay(now)) / 86_400_000);
const list = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** "today", "tomorrow", "yesterday", "Monday" within the week, else "18 Dec". */
export function dayWords(at: number, now = Date.now()): string {
  const diff = dayDiff(at, now);
  const date = new Date(at);
  if (diff === 0) return "today";
  if (diff === 1) return "tomorrow";
  if (diff === -1) return "yesterday";
  if (diff > 1 && diff < 7) return date.toLocaleDateString(undefined, { weekday: "long" });
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/** "tomorrow at 09:00". */
export const atWords = (at: number, now = Date.now()) => `${dayWords(at, now)} at ${clock(new Date(at))}`;

/** A run's time in its list: "Today 09:00", "Wed 09:00", "12 Dec 09:00". */
export function runTime(at: number, now = Date.now()): string {
  const diff = dayDiff(at, now);
  const date = new Date(at);
  const day = diff === 0 ? "Today" : diff === -1 ? "Yesterday" : diff > -7 && diff < 0 ? date.toLocaleDateString(undefined, { weekday: "short" }) : date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
  return `${day} ${clock(date)}`;
}

/** How soon, short, for the list: "in 40 min", "in 3 h", "in 2 d". */
export function soonWords(at: number, now = Date.now()): string {
  const minutes = Math.max(1, Math.round((at - now) / 60_000));
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `in ${hours} h` : `in ${Math.round(hours / 24)} d`;
}

/** "Weekdays at 09:00", "Mondays and Fridays at 08:00", "Every hour at :15", "Once, tomorrow at 09:00". */
export function whenWords(when: When, now = Date.now()): string {
  switch (when.kind) {
    case "once":
      return `Once, ${atWords(when.at, now)}`;
    case "hourly":
      return `Every hour at :${pad(when.minute)}`;
    case "daily":
      return `Every day at ${when.time}`;
    case "weekdays":
      return `Weekdays at ${when.time}`;
    case "weekly":
      return `${list(DAYS.filter((each) => when.days.includes(each.day)).map((each) => each.name)) || "No day"} at ${when.time}`;
  }
}

/**
 * When `when` would first run after `now`, for the form's read-back before anything is made; Rust works out the real
 * `next` and the page shows that. null for a time that has passed or no day picked.
 */
export function firstRun(when: When, now = Date.now()): number | null {
  if (when.kind === "once") return when.at > now ? when.at : null;
  const at = new Date(now);
  at.setSeconds(0, 0);
  if (when.kind === "hourly") {
    at.setMinutes(when.minute);
    return at.getTime() > now ? at.getTime() : at.getTime() + 3_600_000;
  }
  const [hours, minutes] = when.time.split(":").map(Number);
  at.setHours(hours!, minutes!);
  const days = when.kind === "daily" ? [0, 1, 2, 3, 4, 5, 6] : when.kind === "weekdays" ? [1, 2, 3, 4, 5] : when.days;
  for (let step = 0; step < 8; step++, at.setDate(at.getDate() + 1)) if (at.getTime() > now && days.includes(at.getDay())) return at.getTime();
  return null;
}

/** The read-back under the When controls: "Weekdays at 09:00. First run tomorrow at 09:00." */
export function readBack(when: When, now = Date.now()): string {
  const first = firstRun(when, now);
  return first === null ? (when.kind === "weekly" && !when.days.length ? "Pick a day or more." : "Pick a time that's still to come.") : `${whenWords(when, now)}. First run ${atWords(first, now)}.`;
}

/** A run that started no chat, or started late, in plain words. */
export function runWords(run: ScheduleRun): string | null {
  const late = run.ran ? clock(new Date(run.ran)) : null;
  if (run.error) return run.error;
  if (run.note === "working") return "Skipped, the last run was still working";
  if (run.note === "asleep") return late ? `Ran late at ${late}, the computer was asleep` : "Missed, the computer was asleep";
  if (run.note === "closed") return late ? `Ran late at ${late}, Brigadier was closed` : "Missed, Brigadier was closed";
  return null;
}

/** A start argument's value: `--model`'s, `--text`'s. */
export function flagValue(args: string[], flag: string): string | undefined {
  const at = args.indexOf(flag);
  return at < 0 ? undefined : args[at + 1];
}
