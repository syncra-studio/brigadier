// Mockup only: the space-shape drawings' data, the spaces drawings' (../spaces/fake.ts) with the folders as Rust would
// send them, two more loose chats and a space of loose chats only; and a fake daemon (fake.ts's, copied) whose pins are
// today's defaults, Pull requests and Scheduled. Not the app.
import type { Folder } from "../../../shared/spaces";
import type { Project } from "../../../shared/rows";
import type { SessionRow } from "../../src/sidebar/words";
import { MAIN, PROJECTS, ROWS, rowsOf, spaceIdOf, WORK } from "../spaces/fake";

const now = Date.now();
const min = 60_000;
const like = (id: string, from: string, title: string, ago: number, more: Partial<SessionRow> = {}) => ({ ...rowsOf(from)[0]!, id, title, sent: now - ago, updated: now - ago + min, mark: null, state: "idle", ...more }) as SessionRow;

/** Loose chats the spaces drawings don't have: one in Work's Launch week, two in Personal. */
const MORE: SessionRow[] = [
  like("x1", "c3", "Answer the questions people keep asking about the launch", 22 * min),
  like("p1", "c4", "Which espresso grinder under 300?", 3 * 60 * min, { mark: "unread" }),
  like("p2", "c4", "Translate the lease clauses", 26 * 60 * min),
];
export const ALL_ROWS = [...ROWS, ...MORE];
/** The second round's: a pinned chat in website, and two older chats about the launch, so a filter finds three groups. */
export const PINNED_CHAT = like("x2", "w3", "Weekly metrics digest", 5 * 60 * min, { pinned: now });
export const ROUND_TWO = [...ALL_ROWS, PINNED_CHAT, like("l1", "b7", "Launch week build flags", 5 * 24 * 60 * min), like("l2", "w3", "Launch banner copy", 4 * 24 * 60 * min)];
export const row = (id: string) => ALL_ROWS.find((each) => each.id === id)!;

/** A space of loose chats only: no project yet. */
export const PERSONAL: Project = { ...MAIN, id: "personal", name: "Personal", icon: "emoji:🌿", colour: 5 };
export const spaceOfRow = (each: SessionRow) => (["c4", "p1", "p2"].includes(each.id) ? (each.id === "c4" ? "main" : "personal") : spaceIdOf(each));
export const rowsInSpace = (space: string) => ALL_ROWS.filter((each) => spaceOfRow(each) === space);
export { MAIN, WORK };

const folder = (id: string, name: string, space: string, project: string | null, place: number, open: boolean): Folder => ({ id, name, space, project, parent: null, place, open });
/** Launch week in Work's loose chats; Sidebar, closed, in brigadier's group. */
export const FOLDERS: Folder[] = [folder("f-launch", "Launch week", "work", null, now - 16 * min, true), folder("f-sidebar", "Sidebar", "work", "brigadier", now - 24 * min, false)];
const WITHIN: Record<string, string> = { c3: "f-launch", x1: "f-launch", b2: "f-sidebar", b3: "f-sidebar" };
export const within = (each: { id: string }) => WITHIN[each.id] ?? null;
export const project = (id: string) => PROJECTS.find((each) => each.id === id)!;

const PINS = [
  { id: "page:pulls", kind: "page", page: "pulls" },
  { id: "page:scheduled", kind: "page", page: "scheduled" },
];
const MODELS = [{ provider: "claude-code", label: "Claude Code", mark: null, account: null, models: [{ id: "default", name: "Default", efforts: ["low", "medium", "high"], defaultEffort: "medium" }], levels: ["ask", "auto"], level: "auto", held: false }];

function answer(args: string[]): object | null {
  const [verb, sub] = args;
  if (verb === "projects") return sub ? {} : { found: [], parent: "/Users/sam/code/" };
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
    if (op === "subscribe") return say({ re: id, ok: true, n: 0, rows: ALL_ROWS, projects: PROJECTS });
    const reply = op === "run" ? answer(args) : null;
    say(reply ? { re: id, ok: true, ...reply } : { re: id, ok: false, error: "Not in this mockup" });
  };
  window.postMessage("daemon-port", "*", [port1]);
  say({ status: "running", pid: 1, version: "mockup", build: 0 });
}
