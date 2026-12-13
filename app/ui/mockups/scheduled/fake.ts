// Mockup only: the Scheduled drawings' made-up schedules, their runs and the sessions they started, and a fake daemon
// (pages/fake.ts's, copied) that also answers pins and Home's draft. Not the app.
import type { Mark, Project } from "../../../shared/rows";
import type { SessionRow } from "../../src/sidebar/words";

const project = (id: string, name: string, added: number, more: Partial<Project> = {}): Project => ({ id, name, folder: `/Users/sam/code/${id}`, trusted: true, setup: "", include: [], added, ...more });
export const PROJECTS: Project[] = [project("brigadier", "brigadier", 0, { colour: 2 }), project("website", "website", 1), project("mobile", "mobile", 2, { icon: "emoji:📱" })];

const now = Date.now();
const min = 60_000;
const hour = 60 * min;
const row = (id: string, title: string, projectId: string, ago: number, more: object = {}) =>
  ({ id, title, project: projectId, state: "idle", reason: null, mark: null, resets: null, sent: now - ago, finished: now - ago + min, backend: "agent", updated: now - ago + min, items: 4, error: null, ...more }) as unknown as SessionRow;
const working = { state: "running", mark: "working" };
export const ROWS: SessionRow[] = [
  row("s1", "Split invoice export", "brigadier", 12 * min, working),
  // The schedule's last run, a session like any: named after it, its answer not read yet.
  row("run1", "Morning triage", "brigadier", 3 * hour, { mark: "unread" }),
  row("s2", "Fix flaky sign-in test", "brigadier", 2 * hour),
  row("s3", "Dark mode for settings", "brigadier", 5 * hour),
  row("s4", "Landing page hero", "website", 6 * hour),
  row("s5", "TestFlight build 214", "mobile", 9 * hour),
];

export type Schedule = { id: string; name: string; project: string; when: string; next: string | null; prompt: string };
export const SCHEDULES: Schedule[] = [
  { id: "triage", name: "Morning triage", project: "brigadier", when: "Weekdays at 09:00", next: "in 3 h", prompt: "Look at the issues opened since the last run. Label each one, link duplicates, and list anything that looks urgent at the top." },
  { id: "deps", name: "Update dependencies", project: "website", when: "Mondays at 08:00", next: "in 2 d", prompt: "Update dependencies, run the build, and open a pull request if it passes." },
  { id: "summary", name: "What changed", project: "mobile", when: "Daily at 18:00", next: null, prompt: "Sum up what changed today on main, in a few lines." },
];

/** A run of the picked schedule: its chat's mark and last line, or a quiet line where no chat started. */
export type Run = { at: string; mark?: Mark; line: string; took?: string; quiet?: boolean };
export const RUNS: Run[] = [
  { at: "Today 09:00", mark: "working", line: "Reading 4 new issues", took: "6 min" },
  { at: "Yesterday 09:00", line: "Ran late at 10:42, the computer was asleep", quiet: true },
  { at: "Wed 09:00", mark: "unread", line: "2 new issues, both labelled", took: "3 min" },
  { at: "Tue 09:00", mark: "needs", line: "Close issue 412 as a duplicate?", took: "4 min" },
  { at: "Mon 09:00", line: "Skipped, the last run was still working", quiet: true },
  { at: "Last Fri 09:00", mark: null, line: "No new issues", took: "1 min" },
];

export const STARTERS = ["Every morning, sum up what changed since yesterday", "On weekdays, triage new issues and label them", "Every Monday, update dependencies and open a pull request"];

const PINS = [
  { id: "page:home", kind: "page", page: "home" },
  { id: "page:pulls", kind: "page", page: "pulls" },
  // Drawn over by the mockup as Scheduled's tile: there is no such page pin yet.
  { id: "page:scheduled", kind: "web", url: "https://scheduled.invalid", label: "Scheduled" },
];
const MODELS = [{ provider: "claude-code", label: "Claude Code", mark: null, account: null, models: [{ id: "default", name: "Default", efforts: ["low", "medium", "high"], defaultEffort: "medium" }], levels: ["ask", "auto"], level: "auto", held: false }];

function answer(args: string[], pinned: boolean, typed: string): object | null {
  const [verb, sub] = args;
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

export function fakeDaemon({ pinned = false, typed = "" }: { pinned?: boolean; typed?: string } = {}) {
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
    const reply = op === "run" ? answer(args, pinned, typed) : null;
    if (!reply) console.info("mockup: not answered", op, args.join(" "));
    say(reply ? { re: id, ok: true, ...reply } : { re: id, ok: false, error: "Not in this mockup" });
  };
  window.postMessage("daemon-port", "*", [port1]);
  say({ status: "running", pid: 1, version: "mockup", build: 0 });
}
