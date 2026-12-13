// Mockup only: a busy Work space (brigadier, website, relay) and a quieter Main (mobile, docs), as Rust would send them:
// chats in every state, two pinned, a folder and a live folder of a schedule's runs; and a fake daemon (../space-shape's,
// copied) that also answers the schedule's list. Not the app.
import type { Folder, Space as UserSpace } from "../../../shared/spaces";
import type { Project } from "../../../shared/rows";
import type { Schedule } from "../../../shared/schedules";
import { firstRun } from "../../../shared/scheduled";
import type { Space } from "../../src/sidebar/space";
import type { Spaces } from "../../src/sidebar/spaces";
import type { SessionRow } from "../../src/sidebar/words";
import { PROJECTS } from "../spaces/fake";

const now = Date.now();
const min = 60_000;
const hour = 60 * min;

export const WORK_SPACE: UserSpace = { id: "work", name: "Work", icon: "emoji:💼", colour: 8 };
export const MAIN_SPACE: UserSpace = { id: "main", name: "Main", icon: "emoji:🏠", colour: 6 };
const projectIn = (id: string, space: string) => ({ ...PROJECTS.find((each) => each.id === id)!, space });
export const IN: Record<string, Project[]> = {
  work: ["brigadier", "website", "relay"].map((id) => projectIn(id, "work")),
  main: ["mobile", "docs", "dotfiles"].map((id) => projectIn(id, "main")),
};
export const ALL_PROJECTS = [...IN.work!, ...IN.main!];
export const project = (id: string) => ALL_PROJECTS.find((each) => each.id === id)!;

const row = (id: string, title: string, projectId: string | null, ago: number, more: object = {}) =>
  ({ id, title, project: projectId, space: projectId ? undefined : "work", state: "idle", reason: null, mark: null, resets: null, sent: now - ago, finished: now - ago + min, backend: "agent", updated: now - ago + min, items: 4, error: null, folder: projectId && `/Users/sam/code/${projectId}`, ...more }) as unknown as SessionRow;
export const working = { state: "running", mark: "working", running: true };
const question = { state: "waiting_answer", mark: "needs", reason: "Keep the old order, or sort by last send?" };
const approval = { state: "waiting_answer", mark: "needs", reason: { approval: "a1" } };
const failed = { state: "failed", mark: "amber", error: "The agent exited: out of memory" };
const unread = { mark: "unread" };

/** Work: 16 chats and 3 runs. Two ask (a question, a permission), one failed, three run, four finished unread, the rest read. */
export const WORK_ROWS: SessionRow[] = [
  row("k1", "Release checklist", "brigadier", 5 * 24 * hour, { pinned: now - 2 * hour }),
  row("k2", "Weekly metrics digest", "website", 7 * hour, { pinned: now - 3 * hour }),
  row("s1", "Split invoice export", "brigadier", 12 * min, working),
  row("b2", "Sidebar folders", "brigadier", 25 * min, question),
  row("b3", "Space switcher keys", "brigadier", 30 * min, working),
  row("b5", "Changelog wording", "brigadier", 2 * hour, unread),
  row("b6", "Fix flaky sign-in test", "brigadier", 4 * hour),
  row("b7", "Theme tokens audit", "brigadier", 26 * hour),
  row("b1", "Release notes for 0.3", "brigadier", 3 * 24 * hour),
  row("w1", "Landing page hero", "website", 15 * min, working),
  row("w2", "Pricing table on mobile", "website", 6 * hour, unread),
  row("w3", "Docs search", "website", 30 * hour),
  row("r1", "Relay timeouts on slow Wi-Fi", "relay", 50 * min, approval),
  row("r2", "Rebuild the relay image", "relay", 2 * hour, failed),
  row("c1", "What's a good name for a CLI flag?", null, 20 * min, unread),
  row("c3", "Draft the launch post", null, 5 * hour),
  // Morning triage's runs, in its live folder in brigadier's group.
  row("t1", "Today · 3 new, 1 urgent", "brigadier", 3 * hour, unread),
  row("t3", "Wed · 2 new, both labelled", "brigadier", 96 * hour),
  row("t4", "Tue · Nothing new", "brigadier", 120 * hour),
];

/** Main: the second space, for the tint: a quieter week. */
export const MAIN_ROWS: SessionRow[] = [
  row("m9", "App Store screenshots", "mobile", 9 * hour, { pinned: now - hour }),
  row("m1", "Push notification sound", "mobile", 45 * min, approval),
  row("m3", "Offline mode for drafts", "mobile", 8 * min, working),
  row("m2", "TestFlight build 214", "mobile", 9 * hour, unread),
  row("m4", "Dark mode icons", "mobile", 50 * hour),
  row("d1", "Write the spaces guide", "docs", 18 * min, working),
  row("d2", "Fix broken links", "docs", 50 * hour),
  row("d3", "Screenshots for the guide", "docs", 4 * hour, unread),
  row("f1", "Tidy zsh startup", "dotfiles", 70 * hour),
  row("c4", "Plan the Lisbon trip", null, 35 * min, { ...question, reason: "Two nights or three in Porto?" }),
  row("c5", "Which espresso grinder under 300?", null, 3 * hour),
].map((each) => (each.project ? each : ({ ...each, space: "main" } as SessionRow)));
export const ALL_ROWS = [...WORK_ROWS, ...MAIN_ROWS];
export const rowOf = (id: string) => ALL_ROWS.find((each) => each.id === id)!;

const folder = (id: string, name: string, space: string, projectId: string | null, place: number, more: Partial<Folder> = {}): Folder => ({ id, name, space, project: projectId, parent: null, place, open: true, ...more });
/** Sidebar, a folder in brigadier's group; Morning triage, a live folder of the schedule's runs, there too. */
export const FOLDERS: Folder[] = [folder("f-sidebar", "Sidebar", "work", "brigadier", now - 24 * min), folder("f-triage", "Morning triage", "work", "brigadier", now - 3 * hour + min, { live: { kind: "runs", schedule: "sch-triage" } })];
const WITHIN: Record<string, string> = { b2: "f-sidebar", b3: "f-sidebar", t1: "f-triage", t3: "f-triage", t4: "f-triage" };
export const within = (each: { id: string }) => WITHIN[each.id] ?? null;

/** What a slide is given: the space, its projects and its chats. */
export const spaceOf = (each: UserSpace, rows: SessionRow[]): Space => ({ id: each.id, space: each, projects: IN[each.id], rows });
export const WORK = spaceOf(WORK_SPACE, WORK_ROWS);
export const MAIN = spaceOf(MAIN_SPACE, MAIN_ROWS);
/** The every-space Inbox, the foot's tray. */
export const INBOX_ALL: Space = { id: "all", rows: ALL_ROWS };
/** useSpaces' answer, as `lay` reads it. */
export const SEEN = { list: [WORK_SPACE, MAIN_SPACE], folders: FOLDERS, ofProject: (each) => each.space ?? "work", ofRow: (each) => each.space ?? "work", folded: () => false, within } satisfies Spaces;

const nine = (daysAgo: number) => new Date(new Date().setHours(9, 0, 0, 0) - daysAgo * 24 * hour).getTime();
const TRIAGE: Schedule = {
  id: "sch-triage",
  name: "Morning triage",
  on: true,
  when: { kind: "weekdays", time: "09:00" },
  next: firstRun({ kind: "weekdays", time: "09:00" }),
  start: ["--project", "brigadier", "--backend", "agent", "--text", "Label the issues opened since the last run."],
  runs: [
    { due: nine(0), ran: nine(0), session: "t1" },
    { due: nine(3), ran: nine(3), session: "t3" },
    { due: nine(4), ran: nine(4), session: "t4" },
  ],
};
const PINS = [
  { id: "page:pulls", kind: "page", page: "pulls" },
  { id: "page:scheduled", kind: "page", page: "scheduled" },
];
const MODELS = [{ provider: "agent", label: "Agent", mark: null, account: null, models: [{ id: "default", name: "Default", efforts: ["low", "medium", "high"], defaultEffort: "medium" }], levels: ["ask", "auto"], level: "auto", held: false }];

function answer(args: string[]): object | null {
  const [verb, sub] = args;
  if (verb === "projects") return sub ? {} : { found: [], parent: "/Users/sam/code/" };
  if (verb === "settings") return { settings: {} };
  if (verb === "models") return { groups: MODELS };
  if (verb === "pins") return { rev: 1, pins: PINS };
  if (verb === "tabs") return { rev: 1, active: "chat", tabs: [] };
  if (verb === "panel") return { rev: 1, wrev: 1, width: null, owners: {} };
  if (verb === "draft") return {};
  if (verb === "schedule" && sub === "list") return { schedules: [TRIAGE], rev: 1 };
  return null;
}

export function fakeDaemon() {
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
    if (op === "subscribe") return say({ re: id, ok: true, n: 0, rows: ALL_ROWS.map((each) => ({ ...each, within: within(each) })), projects: ALL_PROJECTS, spaces: [WORK_SPACE, MAIN_SPACE], folders: FOLDERS });
    const reply = op === "run" ? answer(args) : null;
    say(reply ? { re: id, ok: true, ...reply } : { re: id, ok: false, error: "Not in this mockup" });
  };
  window.postMessage("daemon-port", "*", [port1]);
  say({ status: "running", pid: 1, version: "mockup", build: 0 });
}
