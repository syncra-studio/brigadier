// Mockup only: made-up schedules as the contract has them (app/shared/schedules.ts), the sessions their runs started,
// and a fake daemon (pages/fake.ts's, copied) answering `schedule` as Rust does, pins and Home's draft. Not the app.
import type { Project } from "../../../shared/rows";
import type { Schedule } from "../../../shared/schedules";
import { firstRun } from "../../../shared/scheduled";
import type { SessionRow } from "../../src/sidebar/words";

const project = (id: string, name: string, added: number, more: Partial<Project> = {}): Project => ({ id, name, folder: `/Users/sam/code/${id}`, trusted: true, setup: "", include: [], added, ...more });
export const PROJECTS: Project[] = [project("brigadier", "brigadier", 0, { colour: 2 }), project("website", "website", 1), project("mobile", "mobile", 2, { icon: "emoji:📱" })];

const now = Date.now();
const min = 60_000;
const hour = 60 * min;
const day = 24 * hour;
const row = (id: string, title: string, projectId: string, ago: number, more: object = {}) =>
  ({ id, title, project: projectId, state: "idle", reason: null, mark: null, resets: null, sent: now - ago, finished: now - ago + 4 * min, backend: "agent", updated: now - ago + min, items: 4, error: null, ...more }) as unknown as SessionRow;
// The morning's 09:00, `back` days ago.
const nine = (back: number) => new Date(new Date(now - back * day).setHours(9, 0, 0, 0)).getTime();
export const ROWS: SessionRow[] = [
  row("s1", "Split invoice export", "brigadier", 12 * min, { state: "running", mark: "working" }),
  // Sessions the triage schedule's runs started, like any other.
  row("run1", "Triage 4 new issues", "brigadier", now - nine(0), { state: "running", mark: "working" }),
  row("run2", "Label 2 new issues", "brigadier", now - nine(1) - 102 * min, { mark: "unread" }),
  row("run3", "Triage issue 412", "brigadier", now - nine(2), { state: "waiting_answer", reason: "Close issue 412 as a duplicate?" }),
  row("s2", "Fix flaky sign-in test", "brigadier", 2 * hour),
  row("s3", "Dark mode for settings", "brigadier", 5 * hour),
  row("s4", "Landing page hero", "website", 6 * hour),
  row("s5", "TestFlight build 214", "mobile", 9 * hour),
];

const start = (projectId: string, text: string) => ["--backend", "claude-code", "--project", projectId, "--model", "default", "--text", text, "--effort", "medium", "--level", "auto"];
const SCHEDULES: Schedule[] = [
  {
    id: "sch-triage",
    name: "Morning triage",
    on: true,
    when: { kind: "weekdays", time: "09:00" },
    next: firstRun({ kind: "weekdays", time: "09:00" }),
    start: start("brigadier", "Look at the issues opened since the last run. Label each one, link duplicates, and list anything that looks urgent at the top."),
    runs: [
      { due: nine(0), ran: nine(0), session: "run1" },
      { due: nine(1), ran: nine(1) + 102 * min, session: "run2", note: "asleep" },
      { due: nine(2), ran: nine(2), session: "run3" },
      { due: nine(3), note: "working" },
      { due: nine(4), ran: nine(4), session: "gone" },
      { due: nine(7), error: "The project's folder is gone" },
    ],
  },
  { id: "sch-deps", name: "Update dependencies", on: true, when: { kind: "weekly", days: [1], time: "08:00" }, next: firstRun({ kind: "weekly", days: [1], time: "08:00" }), start: start("website", "Update dependencies, run the build, and open a pull request if it passes."), runs: [] },
  { id: "sch-summary", name: "What changed", on: false, when: { kind: "daily", time: "18:00" }, next: null, start: start("mobile", "Sum up what changed today on main, in a few lines."), runs: [] },
];

const PINS = [
  { id: "page:home", kind: "page", page: "home" },
  { id: "page:pulls", kind: "page", page: "pulls" },
  { id: "page:scheduled", kind: "page", page: "scheduled" },
];
const MODELS = [{ provider: "claude-code", label: "Claude Code", mark: null, account: null, models: [{ id: "default", name: "Default", efforts: ["low", "medium", "high"], defaultEffort: "medium" }], levels: ["ask", "auto"], level: "auto", held: false }];

/** How the fake answers `schedule`: as Rust does, or never (loading), or with a failed read, or refusing each change. */
export type Mode = "rust" | "loading" | "error" | "refuse" | "none";

let schedules = SCHEDULES;
let rev = 1;
const named = (given: { name: string; start: string[] }) => given.name || (given.start[given.start.indexOf("--text") + 1] ?? "").split("\n")[0]!.slice(0, 40);

/** `schedule …` as crates/cli/src/schedules.rs answers it: the whole list and a rev that grows, or why not. */
function schedule(args: string[], mode: Mode): object | null | "never" {
  const [verb, id, json] = args;
  if (mode === "loading") return "never";
  if (verb === "list") return mode === "error" ? null : { schedules, rev };
  if (mode === "refuse") return null;
  const given = JSON.parse((verb === "add" ? id : json) ?? "{}");
  if (verb !== "add" && !schedules.some((each) => each.id === id)) return null;
  if ((verb === "add" || verb === "edit") && firstRun(given.when) === null) return null;
  if (verb === "add") schedules = [...schedules, { id: `sch-${rev}${Math.random().toString(36).slice(2, 8)}`, on: true, next: firstRun(given.when), runs: [], ...given, name: named(given) }];
  // A run while the last is still working is skipped, as Rust's is; else it starts a chat (here, one the fake already has).
  const change = (each: Schedule): Schedule =>
    verb === "edit" ? { ...each, ...given, name: named(given) || each.name, next: each.on ? firstRun(given.when) : null }
    : verb === "on" || verb === "off" ? { ...each, on: verb === "on", next: verb === "on" ? firstRun(each.when) : null }
    : verb === "run" ? { ...each, runs: [each.runs[0]?.session === "run1" ? { due: Date.now(), note: "working" } : { due: Date.now(), ran: Date.now(), session: "s1" }, ...each.runs] }
    : each;
  if (verb === "delete") schedules = schedules.filter((each) => each.id !== id);
  else if (verb !== "add") schedules = schedules.map((each) => (each.id === id ? change(each) : each));
  return { schedules, rev: ++rev };
}

function answer(args: string[], pinned: boolean, typed: string, mode: Mode): object | null | "never" {
  const [verb, sub] = args;
  if (verb === "schedule") return schedule(args.slice(1), mode);
  if (verb === "projects") return {};
  if (verb === "settings") return { settings: {} };
  if (verb === "models") return { groups: MODELS };
  if (verb === "pins") return { rev: 1, pins: pinned ? PINS : [] };
  if (verb === "tabs") return { rev: 1, active: "chat", tabs: [] };
  if (verb === "panel") return { rev: 1, wrev: 1, width: null, owners: {} };
  // Home's draft holds the typed prompt; a session's holds nothing.
  if (verb === "draft") return sub?.startsWith("@home") && typed ? { draft: JSON.stringify({ parts: [typed], attachmentIds: [] }) } : {};
  return null;
}

// Rust's own words for what it refused.
const refusal = (args: string[]) => (args[0] !== "schedule" ? "Not in this mockup" : args[1] === "list" ? "Couldn't read schedules.json" : args[1] === "add" || args[1] === "edit" ? "Pick a time that's still to come." : "That schedule is gone.");

export function fakeDaemon({ pinned = false, typed = "", mode = "rust" }: { pinned?: boolean; typed?: string; mode?: Mode } = {}) {
  if (mode === "none") schedules = [];
  const { port1, port2 } = new MessageChannel();
  const say = (frame: object) => {
    const json = new TextEncoder().encode(JSON.stringify(frame));
    const out = new Uint8Array(4 + json.length);
    new DataView(out.buffer).setUint32(0, json.length);
    out.set(json, 4);
    port2.postMessage(out);
  };
  port2.onmessage = ({ data }: MessageEvent<Uint8Array>) => {
    const { id, op, args = [] } = JSON.parse(new TextDecoder().decode(data.subarray(4)));
    if (op === "subscribe") return say({ re: id, ok: true, n: 0, rows: ROWS, projects: PROJECTS });
    const reply = op === "run" ? answer(args, pinned, typed, mode) : null;
    if (reply === "never") return;
    if (!reply) console.info("mockup: not answered", op, args.join(" "));
    const out = () => say(reply ? { re: id, ok: true, ...reply } : { re: id, ok: false, error: refusal(args) });
    // A change takes a moment, as Rust's write does, so it's seen showing at once.
    if (args[0] === "schedule" && args[1] !== "list") setTimeout(out, 400);
    else out();
  };
  window.postMessage("daemon-port", "*", [port1]);
  say({ status: "running", pid: 1, version: "mockup", build: 0 });
}
