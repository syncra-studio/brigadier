// Mockup only: the Spaces drawings' made-up projects, spaces, folders and chats, and a fake daemon (scheduled/fake.ts's,
// copied) that also answers the New project page's nearby folders. Not the app.
import type { Project } from "../../../shared/rows";
import type { Schedule } from "../../../shared/schedules";
import { firstRun } from "../../../shared/scheduled";
import type { SessionRow } from "../../src/sidebar/words";

const project = (id: string, name: string, added: number, more: Partial<Project> = {}): Project => ({ id, name, folder: `/Users/sam/code/${id}`, trusted: true, setup: "", include: [], added, ...more });
export const PROJECTS: Project[] = [
  project("brigadier", "brigadier", 0, { colour: 2 }),
  project("website", "website", 1, { colour: 4 }),
  project("mobile", "mobile", 2, { icon: "emoji:📱", colour: 7 }),
  project("relay", "relay", 3, { colour: 1 }),
  project("docs", "docs", 4, { colour: 3 }),
  project("dotfiles", "dotfiles", 5, { colour: 0 }),
];
export const projectOf = (id: string) => PROJECTS.find((each) => each.id === id)!;
/** The chat the window shows: `chat=` in a window's frame, else the running one in brigadier. */
export const ACTIVE = new URLSearchParams(location.search).get("chat") ?? "s1";

// The user's spaces: no folder of their own, only a name, an icon and a tint, drawn with a project's badge. Main is the
// one everyone starts with; Work was made, and brigadier, website and relay moved into it.
const space = (id: string, name: string, icon: string | null, colour: number): Project => ({ ...project(id, name, 9, { colour }), folder: "", icon });
export const MAIN = space("main", "Main", "emoji:🏠", 6);
export const WORK = space("work", "Work", "emoji:💼", 8);
export const UNTITLED = space("untitled", "Untitled", null, 9);
export const IN_WORK = ["brigadier", "website", "relay"];

const now = Date.now();
const min = 60_000;
const hour = 60 * min;
const row = (id: string, title: string, projectId: string | null, ago: number, more: object = {}) =>
  ({ id, title, project: projectId, state: "idle", reason: null, mark: null, resets: null, sent: now - ago, finished: now - ago + min, backend: "agent", updated: now - ago + min, items: 4, error: null, folder: projectId && `/Users/sam/code/${projectId}`, ...more }) as unknown as SessionRow;
const working = { state: "running", mark: "working", running: true };
const question = { state: "waiting_answer", mark: "needs", reason: "Keep the old order, or sort by last send?" };
const approval = { state: "waiting_answer", mark: "needs", reason: { approval: "a1" } };
const failed = { state: "failed", mark: "amber", error: "The agent exited: out of memory" };
const unread = { mark: "unread" };

export const ROWS: SessionRow[] = [
  row("s1", "Split invoice export", "brigadier", 12 * min, working),
  row("b1", "Release notes for 0.3", "brigadier", 3 * 24 * hour),
  row("b2", "Sidebar folders", "brigadier", 25 * min, question),
  row("b3", "Space switcher keys", "brigadier", 30 * min, working),
  row("b4", "Notarize the build", "brigadier", 40 * min, working),
  row("b5", "Changelog wording", "brigadier", 2 * hour, unread),
  row("b6", "Fix flaky sign-in test", "brigadier", 4 * hour, unread),
  row("b7", "Theme tokens audit", "brigadier", 26 * hour),
  row("w1", "Landing page hero", "website", 15 * min, working),
  row("w2", "Pricing table on mobile", "website", 6 * hour, unread),
  row("w3", "Docs search", "website", 30 * hour),
  row("m1", "Push notification sound", "mobile", 45 * min, approval),
  row("m2", "TestFlight build 214", "mobile", 9 * hour),
  row("r1", "Relay timeouts on slow Wi-Fi", "relay", 50 * min, working),
  row("r2", "Rebuild the relay image", "relay", 2 * hour, failed),
  row("d1", "Write the spaces guide", "docs", 3 * hour, unread),
  row("d2", "Fix broken links", "docs", 50 * hour),
  row("f1", "Tidy zsh startup", "dotfiles", 70 * hour),
  // Chats with no project, loose in the space they were started in: c1 to c3 in Work, c4 in Main.
  row("c1", "What's a good name for a CLI flag?", null, 20 * min, unread),
  row("c2", "Summarise this RFC", null, 70 * min, working),
  row("c3", "Draft the launch post", null, 17 * min),
  row("c4", "Plan the Lisbon trip", null, 35 * min, question),
];
// Morning triage's runs, kept in its live folder, newest first: chats like any, named by their day and what they found.
export const RUNS: SessionRow[] = [
  row("t1", "Today · 3 new, 1 urgent", "brigadier", 3 * hour, unread),
  row("t2", "Thu · Close issue 412 as a dupe?", "brigadier", 72 * hour, { ...question, reason: "Close issue 412 as a duplicate?" }),
  row("t3", "Wed · 2 new, both labelled", "brigadier", 96 * hour),
  row("t4", "Tue · Nothing new", "brigadier", 120 * hour),
  row("t5", "Mon · 5 new, 2 duplicates", "brigadier", 144 * hour),
];
/** Work's schedules, for the Live folder menu. */
export const SCHEDULES = ["Morning triage", "Update dependencies"];
// The same two as Rust keeps them, for the Scheduled page: Morning triage's runs are RUNS, Friday's started late.
const nine = (daysAgo: number) => new Date(new Date().setHours(9, 0, 0, 0) - daysAgo * 24 * hour).getTime();
const start = (project: string, text: string) => ["--project", project, "--backend", "claude-code", "--model", "default", "--text", text];
const KEPT: Schedule[] = [
  {
    id: "sch-triage",
    name: "Morning triage",
    on: true,
    when: { kind: "weekdays", time: "09:00" },
    next: firstRun({ kind: "weekdays", time: "09:00" }),
    start: start("brigadier", "Look at the issues opened since the last run. Label each one, link duplicates, and list anything urgent at the top."),
    runs: [
      { due: nine(0), ran: nine(0), session: "t1" },
      { due: nine(1), ran: nine(1) + 102 * min, note: "asleep" },
      { due: nine(3), ran: nine(3), session: "t2" },
      { due: nine(4), ran: nine(4), session: "t3" },
      { due: nine(5), ran: nine(5), session: "t4" },
      { due: nine(6), ran: nine(6), session: "t5" },
    ],
  },
  { id: "sch-deps", name: "Update dependencies", on: true, when: { kind: "weekly", days: [1], time: "08:00" }, next: firstRun({ kind: "weekly", days: [1], time: "08:00" }), start: start("website", "Update dependencies, run the build, and open a pull request if it passes."), runs: [] },
];
/** Pull requests waiting on you in Work's projects: drawn, not the real PrRow. */
export type Pull = { number: number; title: string; state: "open" | "draft"; fresh?: boolean };
export const PULLS: Pull[] = [
  { number: 214, title: "Move projects", state: "open", fresh: true },
  { number: 88, title: "Pricing on phones", state: "open" },
  { number: 209, title: "Keep schedules", state: "draft" },
  { number: 41, title: "Wi-Fi backoff", state: "open" },
];

/** Which space a chat is in: its project's, or for a loose chat the one it was started in. */
export const spaceIdOf = (each: SessionRow) => (each.project ? (IN_WORK.includes(each.project) ? "work" : "main") : each.id === "c4" ? "main" : "work");
export const rowsOf = (...ids: string[]) => ids.map((id) => ROWS.find((each) => each.id === id)!);
export const rowsIn = (projectId: string | null) => ROWS.filter((each) => each.project === projectId);

const PINS = [
  { id: "page:home", kind: "page", page: "home" },
  { id: "page:pulls", kind: "page", page: "pulls" },
];
const MODELS = [{ provider: "claude-code", label: "Claude Code", mark: null, account: null, models: [{ id: "default", name: "Default", efforts: ["low", "medium", "high"], defaultEffort: "medium" }], levels: ["ask", "auto"], level: "auto", held: false }];
// New space's folders beside your projects.
const NEARBY = ["blog", "infra", "design-system", "scripts", "talks"].map((name, at) => ({ path: `/Users/sam/code/${name}`, name, used: at }));

function answer(args: string[]): object | null {
  const [verb, sub] = args;
  if (verb === "projects") return sub === "nearby" ? { repos: NEARBY } : sub === "github" ? { github: { gh: "missing" } } : sub ? {} : { found: [], parent: "/Users/sam/code/" };
  if (verb === "settings") return { settings: {} };
  if (verb === "models") return { groups: MODELS };
  if (verb === "pins") return { rev: 1, pins: PINS };
  if (verb === "tabs") return { rev: 1, active: "chat", tabs: [] };
  if (verb === "panel") return { rev: 1, wrev: 1, width: null, owners: {} };
  if (verb === "draft") return {};
  if (verb === "schedule" && sub === "list") return { schedules: KEPT, rev: 1 };
  return null;
}

/** `runs`: Morning triage's run chats are in the daemon's rows too, for the Scheduled page. */
export function fakeDaemon({ runs = false } = {}) {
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
    if (op === "subscribe") return say({ re: id, ok: true, n: 0, rows: runs ? [...ROWS, ...RUNS] : ROWS, projects: PROJECTS });
    const reply = op === "run" ? answer(args) : null;
    if (!reply) console.info("mockup: not answered", op, args.join(" "));
    say(reply ? { re: id, ok: true, ...reply } : { re: id, ok: false, error: "Not in this mockup" });
  };
  window.postMessage("daemon-port", "*", [port1]);
  say({ status: "running", pid: 1, version: "mockup", build: 0 });
}
