// Mockup only: the Spaces drawings' made-up projects, spaces, folders and sessions, and a fake daemon (scheduled/fake.ts's,
// copied) that also answers New space's nearby folders. Not the app.
import type { Project } from "../../../shared/rows";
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

// B's and C's made spaces: no folder of their own, only a name, an icon and a colour, drawn with a project's badge.
const space = (id: string, name: string, icon: string | null, colour: number): Project => ({ ...project(id, name, 9, { colour }), folder: "", icon });
export const WORK = space("work", "Work", "emoji:💼", 8);
export const PERSONAL = space("personal", "Personal", "emoji:🏡", 6);
export const CLIENT = space("client", "Client work", null, 5);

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
const pinned = { pinned: now - hour };

export const ROWS: SessionRow[] = [
  row("s1", "Split invoice export", "brigadier", 12 * min, working),
  row("b1", "Release notes for 0.3", "brigadier", 3 * 24 * hour, pinned),
  row("b2", "Sidebar folders", "brigadier", 25 * min, question),
  row("b3", "Space switcher keys", "brigadier", 30 * min, working),
  row("b4", "Notarize the build", "brigadier", 40 * min, working),
  row("b5", "Changelog wording", "brigadier", 2 * hour, unread),
  row("b6", "Fix flaky sign-in test", "brigadier", 4 * hour, unread),
  row("b7", "Theme tokens audit", "brigadier", 26 * hour),
  row("w1", "Landing page hero", "website", 15 * min, working),
  row("w2", "Pricing table on mobile", "website", 6 * hour, unread),
  row("w3", "Docs search", "website", 30 * hour, pinned),
  row("m1", "Push notification sound", "mobile", 45 * min, approval),
  row("m2", "TestFlight build 214", "mobile", 9 * hour),
  row("r1", "Relay timeouts on slow Wi-Fi", "relay", 50 * min, working),
  row("r2", "Rebuild the relay image", "relay", 2 * hour, failed),
  row("d1", "Write the spaces guide", "docs", 3 * hour, unread),
  row("d2", "Fix broken links", "docs", 50 * hour),
  row("f1", "Tidy zsh startup", "dotfiles", 70 * hour),
  row("c1", "What's a good name for a CLI flag?", null, 20 * min, unread),
  row("c2", "Summarise this RFC", null, 70 * min, working),
];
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
    if (op === "subscribe") return say({ re: id, ok: true, n: 0, rows: ROWS, projects: PROJECTS });
    const reply = op === "run" ? answer(args) : null;
    if (!reply) console.info("mockup: not answered", op, args.join(" "));
    say(reply ? { re: id, ok: true, ...reply } : { re: id, ok: false, error: "Not in this mockup" });
  };
  window.postMessage("daemon-port", "*", [port1]);
  say({ status: "running", pid: 1, version: "mockup", build: 0 });
}
