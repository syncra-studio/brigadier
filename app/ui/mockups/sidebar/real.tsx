// The real app (main.tsx: its sidebar, tab bar, main card, side panel and the space's tint) outside Electron, on a fake
// daemon with made-up sessions. Not the app. `?state=`:
//   project      a project space in full use, a session open on its branch
//   inbox        the Inbox in full use: pinned, Needs you, Working, Quiet, from several projects and chats with none
//   empty        the Inbox with nothing in it
//   folder       a folder of several repositories: its space and a session working in two repos; `&view=home` its
//                Home picker, `&view=settings` its Project settings
// `&pill=single|a|b|c` the rebuilt top pill; a|b|c on folder: three ways to show several repos (pill.tsx)
// `&upd=` updates: the pill at the Library's foot, its menu, Settings (updates.tsx)
import "./shim";
import { agents, openUpdates, startRun } from "./updates";
import "./mockup.css";

const query = new URLSearchParams(location.search);
const STATE = query.get("state") ?? "project";
const VIEW = query.get("view");

const now = Date.now();
const min = 60_000;
const hour = 60 * min;

const project = (id: string, name: string, at: number, more: object = {}) => ({ id, name, folder: `/Users/sam/code/${id}`, trusted: true, setup: "", include: [], added: at, ...more });
const PROJECTS = [
  project("brigadier", "brigadier", 1),
  project("website", "website", 2),
  project("mobile", "mobile", 3, { icon: "emoji:📱" }),
  project("platform", "platform", 4, { kind: "folder" }),
];
const REPOS = ["api-gateway", "auth", "billing", "notifications", "web-app"];

let made = 0;
/** A session's row as Rust sends it: quiet and read unless `more` says otherwise. */
const row = (title: string, projectId: string | null, ago: number, more: object = {}) => ({
  id: `s${++made}`,
  title,
  project: projectId,
  state: "idle",
  reason: null,
  mark: null,
  resets: null,
  sent: now - ago,
  finished: now - ago + min,
  updated: now - ago + min,
  backend: "agent",
  items: 12,
  error: null,
  folder: projectId ? `/Users/sam/.brigadier/worktrees/${projectId}-${made}` : null,
  ...more,
});
const working = { state: "running", mark: "working", running: true };
const question = { state: "waiting_answer", mark: "needs", reason: "Keep the old saved panel state, or start fresh?" };
const approval = { state: "waiting_answer", mark: "needs", reason: { approval: "a1" } };
const failed = { state: "failed", mark: "amber", error: "The agent exited: out of memory" };
const unread = { mark: "unread", finished: now - 5 * min };
const background = { state: "idle_jobs", mark: "background", background: [{ id: "j1", command: "pnpm dev", ports: [5173] }] };
const limited = { state: "limited", mark: "amber", resets: now + 2 * hour };
const pr = (number: number, health: string) => ({ prs: { prs: [{ number, title: "Sidebar branch menu", state: "open", health, failed: 0, branch: "sam/sidebar-branch-menu", base: "main" }] } });

// The project space: every kind of row, a lead with its workers, one with a pull request.
const lead = row("Redesign the side panel", "brigadier", 40 * min, { ...working, workersBusy: true, workerNeeds: true });
const BRIGADIER = [
  row("Release notes for 0.3", "brigadier", 3 * 24 * hour, { pinned: now - 2 * hour }),
  row("Relay timeouts on slow Wi-Fi", "brigadier", 50 * min, { ...working, pinned: now - hour }),
  row("Sidebar branch menu", "brigadier", 8 * min, { ...working, ...pr(512, "running") }),
  lead,
  { ...row("Panel memory migration", "brigadier", 30 * min, working), worker: { parent: lead.id } },
  { ...row("Session keys ⌘1–9", "brigadier", 30 * min, question), worker: { parent: lead.id } },
  row("Model picker keys", "brigadier", 25 * min, question),
  row("Delete old worktrees on archive", "brigadier", 20 * min, approval),
  row("Rebuild the relay image", "brigadier", 2 * hour, failed),
  row("Onboarding sound", "brigadier", 3 * hour, unread),
  row("Storybook for the tab bar", "brigadier", 4 * hour, background),
  row("Usage limits copy", "brigadier", 5 * hour, limited),
  row("Fix flaky drill on CI", "brigadier", 26 * hour),
  row("Theme tokens audit", "brigadier", 50 * hour),
];
const OTHERS = [
  row("Landing page hero", "website", 15 * min, working),
  row("Pricing table on mobile", "website", 6 * hour, unread),
  row("Docs search", "website", 30 * hour, { pinned: now - 30 * hour }),
  row("Push notification sound", "mobile", 45 * min, question),
  row("TestFlight build 214", "mobile", 9 * hour),
  row("What's a good name for a CLI flag?", null, 12 * min, unread),
  row("Summarise this RFC", null, 70 * min, working),
  row("Trip packing list", null, 2 * 24 * hour),
];
// The folder: one session in two of its repositories, working.
const across = row("Rate limits across gateway and billing", "platform", 6 * min, { ...working, folder: "/Users/sam/code/platform" });
const PLATFORM = [
  across,
  row("Auth token refresh", "platform", 3 * hour, unread),
  row("Notifications retry queue", "platform", 26 * hour),
];
const ROWS = STATE === "empty" ? [] : STATE === "folder" ? [...PLATFORM, ...OTHERS] : [...BRIGADIER, ...OTHERS, ...PLATFORM];

const PINS = [
  { id: "page:home", kind: "page", page: "home" },
  { id: "page:pulls", kind: "page", page: "pulls" },
  { id: "pin-docs", kind: "web", url: "https://docs.brigadier.sh", label: "Docs" },
  { id: "pin-note", kind: "note", project: "brigadier", note: "n1", label: "Launch plan", emoji: "🚀" },
];

const space = { project: "brigadier", inbox: "all", empty: "all", folder: "platform" }[STATE] ?? "all";
const open = { project: BRIGADIER[2]!.id, folder: VIEW ? null : across.id }[STATE] ?? null;
localStorage.setItem("sidebar.space", JSON.stringify(space));
localStorage.setItem("sidebar.open", "true");
localStorage.setItem("summary-pinned", String(STATE === "folder"));
if (!query.has("settings")) window.location.hash = open ? `#thread/${open}` : "";

function fakeDaemon() {
  const { port1, port2 } = new MessageChannel();
  const say = (frame: object) => {
    const json = new TextEncoder().encode(JSON.stringify(frame));
    const out = new Uint8Array(4 + json.length);
    new DataView(out.buffer).setUint32(0, json.length);
    out.set(json, 4);
    port2.postMessage(out);
  };
  const run = (args: string[]): object | null => {
    const [verb, a, b] = args;
    if (verb === "profile") return { name: "Sam", intro_version: 1, intro_current: 1, onboarded: true, tour_seen: true, agents: agents() };
    if (verb === "agents") return { agents: agents().filter((each) => !a || a.startsWith("--") || each.name === a) };
    if (verb === "setup") return (b === "update" && startRun(a), {});
    if (verb === "settings") return { awake: "work", awake_lid: false, message_layout: "bubbles", thread_width: "centered" };
    if (verb === "draft") return {};
    if (verb === "models") return { groups: [] };
    if (verb === "tabs") return { rev: 1, active: "chat", tabs: [] };
    if (verb === "pins") return { rev: 1, pins: PINS };
    if (verb === "panel") return { rev: 1, wrev: 1, width: null, owners: {} };
    if (verb === "projects" && a === "inspect" && b?.endsWith("/platform")) return { check: { kind: "folder", repos: REPOS } };
    if (verb === "source" && b === "repos")
      return {
        repos: [
          { name: "api-gateway", claimed: true, changed: true, branch: "sam/rate-limits", added: 184, removed: 22 },
          { name: "billing", claimed: true, changed: true, branch: "sam/rate-limits", added: 61, removed: 9 },
          ...REPOS.filter((each) => each !== "api-gateway" && each !== "billing").map((name) => ({ name, claimed: false, changed: false, branch: "main", added: 0, removed: 0 })),
        ],
      };
    return null;
  };
  port2.onmessage = ({ data }: MessageEvent<Uint8Array>) => {
    const { id, op, args = [], session } = JSON.parse(new TextDecoder().decode(data.subarray(4)));
    if (op === "subscribe") return say({ re: id, ok: true, n: 0, rows: ROWS, projects: PROJECTS });
    if (op === "thread") {
      const shown = ROWS.find((each) => each.id === session);
      const items = [
        { id: "m1", turnId: "t1", n: 1, kind: "message", role: "user", text: `${shown?.title ?? "This"}, please.`, streaming: false, origin: "user", sentAt: now - 8 * min },
        { id: "m2", turnId: "t1", n: 2, kind: "message", role: "assistant", text: "On it. I'll read the code first, then make the smallest change.", streaming: true },
      ];
      return say({ re: id, ok: true, n: 2, session: { id: session, title: shown?.title ?? "", before: null, turns: [{ id: "t1", status: "running", startedAt: now - 8 * min, endedAt: null }], items, mockups: [] } });
    }
    if (op === "git") {
      // A folder session's watch names one of its repositories (`session@repo`).
      const branch = String(session).includes("@") ? "sam/rate-limits" : "sam/sidebar-branch-menu";
      return say({ re: id, ok: true, n: 0, git: { head: { branch, head: "a1b2c3d", upstream: `origin/${branch}`, ahead: 2, behind: 0, checkout: "worktree", remote: "origin" }, files: [] } });
    }
    if (op === "terminal") {
      // A failed CLI update's output, replayed and ended.
      say({ re: id, ok: true, found: true });
      const log = "$ npm install -g @openai/codex@0.99.1\r\nnpm error code EACCES\r\nnpm error syscall rename\r\nnpm error path /usr/local/lib/node_modules/@openai/codex\r\nnpm error EACCES: permission denied, rename '/usr/local/lib/node_modules/@openai/codex'\r\n";
      for (const frame of [{ start: { spawn: 1, cols: 100, rows: 12 } }, { data: btoa(log) }, { exited: true }]) say({ term: session, watch: id, ...frame });
      return;
    }
    const reply = op === "run" ? run(args) : null;
    say(reply ? { re: id, ok: true, ...reply } : { re: id, ok: false, error: "Not in this mockup" });
  };
  window.postMessage("daemon-port", "*", [port1]);
  say({ status: "running", pid: 1, version: "mockup", build: 0 });
}

// Git's watch first: reached through daemon.ts's own imports, it would run before daemon.ts has made its handler.
await import("../../src/panel/git");
await import("../../src/main");
fakeDaemon();
if (STATE === "folder" && VIEW === "home") {
  // The Where pill's picker, open: wait for Home to draw it, then click it.
  const pick = () => { const pill = document.querySelector<HTMLElement>('[aria-label^="Where:"]'); if (pill) pill.click(); else requestAnimationFrame(pick); };
  pick();
}
if (STATE === "folder" && VIEW === "settings") (await import("../../src/projects/store")).openProject("platform");
openUpdates();
if (query.get("pill")) (await import("./pill")).showPill(query.get("pill")!);
