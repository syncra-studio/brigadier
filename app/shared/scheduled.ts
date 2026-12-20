import type { ScheduleRun, When } from "./schedules";

// Scheduled's words and the small formatting that picks them, for both apps; the schedules and their times are Rust's (schedules.ts).

export const SCHEDULE_WORDS = {
  title: "Scheduled",
  new: "New schedule",
  edit: "Edit schedule",
  none: "Nothing scheduled",
  noneLine: "Give an agent a prompt and a time. Pick one to start from, or write your own.",
  /** The composer's Schedule, in its tip. */
  chipLine: "Give an agent a prompt and a time. It starts a new chat each run.",
  schedules: "Schedules",
  search: "Search",
  noMatch: "No matches",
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
  noRuns: "No runs yet",
  chatGone: "Its chat was deleted",
  foot: "Runs while Brigadier is open or in the menu bar. A run missed while the computer slept runs once when it wakes.",
  name: "Name",
  named: "From the prompt",
  when: "When",
  often: "How often",
  time: "Time",
  date: "Date",
  minute: "Minute",
  days: "Days",
  repeat: "Repeat",
  every: "Every",
  hoursApart: (hours: number) => `${hours} hours`,
  day: "Day",
  limit: "Time limit",
  noLimit: "No limit",
  limitLine: "A run still working then is stopped.",
  limitOf: (minutes: number) => (minutes < 60 ? `${minutes} min` : `${minutes / 60} h`),
  /** The decide switch's words, round its minutes. */
  decideBefore: "If I don't answer in",
  decideAfter: "minutes, decide yourself",
  decideLine: "A run that asks you something goes on by itself, so nothing hangs while you're away.",
  /** The run chat's bar, and the wait before a first run. */
  firstRun: (soon: string) => `Runs ${soon}`,
  pause: "Pause",
  resume: "Resume",
  stop: "Stop",
  archived: "Archived schedule",
  undo: "Undo",
  /** Delete on a schedule's row: the schedule and every chat it started. */
  deletedWithRuns: (chats: number) => `stops running${chats ? `, and ${chats === 1 ? "its chat is" : `its ${chats} chats are`} deleted` : ""}.`,
  gone: "This schedule was deleted.",
  advanced: "Advanced",
  project: "Project",
  noProject: "No project",
  worksIn: "Works in",
  copyOf: (branch: string) => `A new copy of ${branch}`,
  noCheckout: "No checkout",
  noCheckoutTip: "An empty folder each run, with no copy of the project.",
  noCheckoutSame: "An empty folder its chat keeps, with no copy of the project.",
  eachRun: "Each run",
  newChat: "New chat",
  sameChat: "Same chat",
  permissions: "Permissions",
  /** Under Home's when: where its runs work, as the picker beside it speaks of the chat's. */
  from: (branch: string) => `Each run works in a new copy of ${branch}.`,
  /** The form's line on Ask. */
  asks: "On Ask, a run stops at its first edit or command and waits for you.",
  /** The raised hand on a schedule. */
  waits: "A run is waiting for you",
  waiting: "Waiting for you",
  schedule: "Schedule",
  save: "Save",
  view: "View",
  change: "Change",
  /** New schedule's tab, one step at a time: what it does, then what the composer lacks. Over its composer till the steps start. */
  what: "Schedule a recurring task",
  whatLine: "Say what an agent should do and when. It runs on its own to fetch updates, send reminders or flag what you missed.",
  askOften: "How often?",
  askDay: "Which day?",
  askTime: "What time?",
  custom: "Custom",
  otherTime: "Other…",
  next: "Continue",
  making: "Scheduling…",
  alwaysCopy: "A schedule works in a new copy each run.",
  /** A schedule in short, on its card and its page. */
  settings: "Settings",
  away: "If I'm away",
  awayOf: (minutes: number) => (minutes ? `Decides itself after ${minutes} min` : "Waits for me"),
  overnight: "Overnight",
  /** The prompt is needed before the schedule can be made. */
  prompt: "Write what each run should do first.",
  /** Rust refuses a start that carries files: said as soon as one is added, before Save. */
  files: "A scheduled chat can't carry attached files. Remove them to save it.",
  scheduled: (first: string | null) => (first ? `Scheduled. First run ${first}.` : "Scheduled."),
  failed: (error: string) => `Couldn't change the schedule: ${error}`,
  loadFailed: "Couldn't load the schedules.",
  pickMinute: "Pick a minute from 0 to 59.",
  pickTime: "Pick a time as HH:MM.",
  typeTime: "Type a time",
  retry: "Try again",
  dismiss: "Dismiss",
  offline: "Reconnecting…",
};

/** How often: `label` side by side in the composer's popover, `repeat` in the form's menu. */
export const OFTEN: { value: When["kind"]; label: string; repeat: string }[] = [
  { value: "once", label: "Once", repeat: "Once" },
  { value: "hourly", label: "Hourly", repeat: "Every hour" },
  { value: "every", label: "Every N h", repeat: "Every few hours" },
  { value: "daily", label: "Daily", repeat: "Every day" },
  { value: "weekdays", label: "Weekdays", repeat: "Weekdays" },
  { value: "weekly", label: "Weekly", repeat: "Every week" },
  { value: "monthly", label: "Monthly", repeat: "Every month" },
];

/** The first question's answers, the rest under Custom; and the times the last one offers. */
export const ASK_OFTEN: When["kind"][] = ["daily", "weekdays", "weekly"];
export const ASK_TIMES = ["08:00", "09:00", "12:00", "18:00"];

/** How many hours apart an `every` runs, from midnight. */
export const EVERY_HOURS = [2, 3, 4, 6, 8, 12];

/** "1st", "22nd", a day of the month. */
export const dayOfMonth = (day: number) => `${day}${[11, 12, 13].includes(day % 100) ? "th" : (["th", "st", "nd", "rd"][day % 10] ?? "th")}`;

/** The days as a week is read, Monday first: each one's number in `days` (0 is Sunday), its letter and its name. */
export const DAYS = [1, 2, 3, 4, 5, 6, 0].map((day) => ({ day, letter: "SMTWTFS"[day]!, name: ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"][day]! }));

/** Six to start from, while there are none: each opens New schedule with its prompt and time. One that looks at its last run runs on in one chat. */
export const SCHEDULE_STARTERS: { name: string; line: string; prompt: string; when: When; same?: boolean }[] = [
  { name: "Morning summary", line: "Every morning, what changed since yesterday", prompt: "Sum up what changed on the main branch since yesterday, in a few lines.", when: { kind: "daily", time: "09:00" } },
  { name: "Triage issues", line: "On weekdays, label new issues", prompt: "Look at the issues opened since the last run. Label each one, link duplicates, and list anything urgent at the top.", when: { kind: "weekdays", time: "09:00" } },
  { name: "Update dependencies", line: "Every Monday, open a pull request", prompt: "Update the dependencies, run the build, and open a pull request if it passes.", when: { kind: "weekly", days: [1], time: "08:00" } },
  { name: "Post to social", line: "Every day, publish what's ready", prompt: "Look at the social posts that are ready and due today. Publish each one, then list what went out, with links.", when: { kind: "daily", time: "10:00" } },
  { name: "Weekly report", line: "Every Friday, what shipped and what's stuck", prompt: "Write a short report of this week: what shipped, what's still in progress, and what's stuck and why.", when: { kind: "weekly", days: [5], time: "16:00" } },
  { name: "Watch a page", line: "Every hour, tell me when it changes", prompt: "Read this page: \nCompare it with the last run and tell me what changed. If nothing did, say so in one line.", when: { kind: "hourly", minute: 0 }, same: true },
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

/** A day of runs, as their list is split: "Today", "Yesterday", "Monday" within the week, else "12 Dec". */
export function dayTitle(at: number, now = Date.now()): string {
  const diff = dayDiff(at, now);
  if (diff < -1 && diff > -7) return new Date(at).toLocaleDateString(undefined, { weekday: "long" });
  const words = dayWords(at, now);
  return words[0]!.toUpperCase() + words.slice(1);
}

/** "10:00". */
export const timeWords = (at: number) => clock(new Date(at));

/** How long a run took: "40 s", "6 min", "1 h 20 min". */
export function tookWords(ms: number): string {
  if (ms < 59_500) return `${Math.round(ms / 1000)} s`;
  const minutes = Math.round(ms / 60_000);
  return minutes < 60 ? `${minutes} min` : [`${Math.floor(minutes / 60)} h`, minutes % 60 && `${minutes % 60} min`].filter(Boolean).join(" ");
}

/** "Next tomorrow 10:00", a schedule's row. */
export const nextWords = (at: number, now = Date.now()) => `Next ${dayWords(at, now)} ${clock(new Date(at))}`;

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
  if (when.kind === "every") {
    // Each `hours` from midnight, the day's last then the next day's midnight.
    for (let step = 0; step < 2; step++, at.setDate(at.getDate() + 1))
      for (let hour = 0; hour < 24; hour += when.hours) if (at.setHours(hour, when.minute) > now) return at.getTime();
    return null;
  }
  const [hours, minutes] = when.time.split(":").map(Number);
  if (when.kind === "monthly") {
    const run = (step: number) => new Date(at.getFullYear(), at.getMonth() + step, when.day, hours, minutes).getTime();
    return run(0) > now ? run(0) : run(1);
  }
  at.setHours(hours!, minutes!);
  const days = when.kind === "daily" ? [0, 1, 2, 3, 4, 5, 6] : when.kind === "weekdays" ? [1, 2, 3, 4, 5] : when.days;
  for (let step = 0; step < 8; step++, at.setDate(at.getDate() + 1)) if (at.getTime() > now && days.includes(at.getDay())) return at.getTime();
  return null;
}

/** The read-back under the When controls: "Weekdays at 09:00. First run tomorrow at 09:00." */
export function readBack(when: When, ran = false, now = Date.now()): string {
  const first = firstRun(when, now);
  return first === null ? (when.kind === "weekly" && !when.days.length ? "Pick a day or more." : "Pick a time that's still to come.") : `${whenWords(when, now)}. ${ran ? "Next" : "First"} run ${atWords(first, now)}.`;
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

/** How a run ended that didn't finish, where Rust has no words of its own for it. */
export const endWords = (how: string) => ({ stopped: "Stopped", limit: "Stopped at its time limit", interrupted: "Interrupted", limited: "Stopped at a usage limit", out_of_credits: "Out of credits", sign_in: "Needs you to sign in" })[how] ?? "Failed";

/** A start argument's value: `--model`'s, `--text`'s. */
export function flagValue(args: string[], flag: string): string | undefined {
  const at = args.indexOf(flag);
  return at < 0 ? undefined : args[at + 1];
}

/** Where its runs work: "Brigadier, a new copy of main", "Brigadier, no checkout", "no project". */
export function placeWords(start: string[], project: { name: string; kind?: string } | undefined): string {
  if (!project) return start.includes("--project") ? "its project was removed" : "no project";
  if (project.kind === "folder") return project.name;
  const base = flagValue(start, "--base");
  return `${project.name}, ${start.includes("--scratch") ? "no checkout" : base ? `a new copy of ${base}` : "a new copy"}`;
}
