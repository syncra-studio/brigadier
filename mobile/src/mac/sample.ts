// Sample lists and a thread for `-screen sessions`, `-screen thread`, the powers', P4a's sheets and the composer's
// (simulator screenshots: no Mac, no network).
import Link, { type Mac } from "../../modules/link";
import type { At } from "../../App";
import type { Problem } from "../pair/pair";
import { FULL_ACCESS } from "../powers/Level";
import type { Power } from "../powers/powers";
import type { Row } from "../../../app/shared/rows";
import type { ModelGroup } from "../../../app/shared/session/model";
import a2ui from "../../../app/shared/samples/a2ui.json";
import approvals from "../../../app/shared/samples/approval-cards.json";
import questions from "../../../app/shared/samples/question-cards.json";
import type { PendingApproval, PendingQuestion } from "../../../app/shared/cards";
import file from "../../../app/shared/samples/file-change.json";
import group from "../../../app/shared/samples/group.json";
import markdown from "../../../app/shared/samples/markdown.json";
import message from "../../../app/shared/samples/message.json";
import shell from "../../../app/shared/samples/shell.json";
import tool from "../../../app/shared/samples/tool.json";
import type { Item } from "../../../app/shared/thread";
import { canned, forMac } from "../compose/state";
import { settingsAsk } from "../lists/Sessions";
import { plan } from "../plan";
import { sessionMenu } from "../sheets/Sheets";
import { sheet } from "../sheets/open";
import { keepImage } from "../thread/Image";
import { loadBoard } from "./sample-board";
import { computers, lists, thread } from "./mac";

// Sent `ago` minutes back: the list goes by the last send, as the desktop's.
const row = (id: string, title: string, project: string | null, mark: Row["mark"], ago: number): Row =>
  ({ id, title, project, mark, state: "idle", reason: null, resets: null, sent: Date.now() - ago * 60_000, finished: 0, backend: "claude", updated: Date.now() - ago * 60_000, items: 1, error: null }) as Row;

/** `powers`: s1 has the level and Overnight pills, a night under way, and a `!` command running that a message waits for; `reply`: s1 is the markdown sample alone. */
export function loadSample(powers = false, reply = false) {
  lists.set({
    ready: true,
    // No Mac is connected in a sample: its rows act as the connected Mac's ("").
    mac: "",
    spaces: [{ id: "main", name: "Default", colour: 4, intensity: 100 }],
    folders: [],
    projects: [
      { id: "p1", name: "brigadier", folder: "", trusted: true, setup: "", include: [], added: 0 },
      { id: "p2", name: "website", folder: "", trusted: true, setup: "", include: [], added: 0 },
    ],
    rows: [
      powers
        ? ({
            ...row("s1", "Fix the failing login test", "p1", "working", 2),
            levels: ["ask", "auto", "full"],
            level: "auto",
            overnight: { state: "night", since: Date.now() - 83 * 60_000, step: "try" },
            queue: { paused: false, items: [{ id: "q1", text: "Then update the changelog" }], running: ["c-sh2"] },
          } as Row)
        : // The reply's #12, a PR its card lists.
          { ...row("s1", "Fix the failing login test", "p1", "needs", 2), prs: reply ? { okAt: 0, error: null, prs: [{ number: 12, title: "Wait for the redirect in the login test", state: "open", health: "ready", failed: 0 }] } : null },
      row("s2", "Speed up the session list", "p1", "working", 5),
      row("s3", "Write the release notes", "p1", "unread", 50),
      row("s7", "Fix the flaky upload test", "p2", "amber", 40),
      { ...row("s4", "New pricing page", "p2", null, 60 * 26), pinned: Date.now() - 60_000 },
      row("s5", "What is IKpsk2?", null, null, 60 * 24 * 3),
      { ...row("s6", "Old onboarding copy", "p2", null, 60 * 24 * 9), archived: Date.now() - 3_600_000 },
    ],
  });
  // The sessions list reads every computer's: the sample's is the focused one (no key).
  computers.set({ "": { ...lists.get(), name: "MacBook Pro" } });
  // The reply's files and folder, as the Mac's `paths` finds them (Refs.tsx).
  const hit = (path: string, folder = false) => ({ path, folder, image: false, opens: true });
  const found = { "login.test.ts": hit("tests/login.test.ts"), "session.ts": hit("src/session.ts"), "src/session.ts": hit("src/session.ts"), "tests/": hit("tests", true) };
  if (reply) canned.reply = (args) => (args[0] === "paths" ? { ok: true, found } : undefined);
  const items = (reply ? markdown.items : [...message.items, ...group.items, ...tool.items, ...file.items, ...(powers ? shell.items : [])]) as Item[];
  thread.set({ id: "s1", status: "ready", session: { id: "s1", title: "Fix the failing login test", before: null, turns: [], items, work: [], approvals: (reply ? [] : [approvals[0]]) as PendingApproval[], questions: (reply ? [] : [questions[2]]) as PendingQuestion[] } });
}

/**
 * `-screen computers`: brigadier on three computers, for the drawer's switch and All's computer names. The Windows PC
 * has a session that needs you; the Mac mini is offline, its last rows kept, one needing you under the MacBook's id s1.
 */
export function loadComputers() {
  loadSample();
  const mac = lists.get();
  computers.set({
    sample: { ...mac, name: "MacBook Pro" },
    win: { ...mac, name: "Windows PC", projects: mac.projects.slice(0, 1), rows: [row("w1", "Port the launcher to Windows", "p1", "working", 3), row("w2", "Fix the path separators", "p1", "needs", 90)] },
    mini: { ...mac, ready: false, name: "Mac mini", projects: mac.projects.slice(1), rows: [row("s1", "Move the site to the new host", "p2", "needs", 70), row("m2", "Compress the hero images", "p2", null, 200)] },
  });
}

/** `-screen <one>` of P4a's: New chat, the thread's ⋯ menu, or one of its sheets, on canned replies. */
export const SHEETS = ["start", "menu", "changes", "files", "file", "mac-files", "background", "shell-output", "plan", "fork", "rewind", "tabs", "workers", "pr", "pr-merged"];
const BEFORE = "import { login } from './auth';\n\ntest('logs in', async () => {\n  const user = await login('a@b.c', 'pw');\n  expect(user).toBeTruthy();\n});\n";
const AFTER = "import { login } from './auth';\n\ntest('logs in', async () => {\n  const user = await login('a@b.c', 'secret');\n  expect(user.id).toBe('u1');\n  expect(user.name).toBe('Ada');\n});\n";
const FILE = { path: "src/auth/login.test.ts", from: null, status: "modified", insertions: 3, deletions: 2 };
const REPLIES: [string, Record<string, any>][] = [
  ["draft @home:p1", { ok: true, rev: 1, draft: JSON.stringify({ parts: ["Add a dark mode switch to Settings, and remember the choice"], attachmentIds: [] }) }],
  ["models --project p1", { ok: true, groups: [{ provider: "claude", label: "Claude Code", short: "Claude", mark: null, unavailable: null, models: [{ id: "opus", name: "Opus 5.5", efforts: ["low", "medium", "high"], default_effort: "high", fast: null, legacy: false }, { id: "sonnet", name: "Sonnet 5.5", efforts: [], default_effort: null, fast: null, legacy: false }] }] }],
  ["projects branches p1", { ok: true, repo: { current: "main", branches: ["fix/login-redirect", "main", "release/1.4"], worktrees: [] } }],
  ["source s1 status", { ok: true, git: { head: { branch: "brigadier/fix-the-failing-login-test" } } }],
  ["source s1 review last", { ok: true, review: { scope: "last", files: [FILE, { ...FILE, path: "src/auth/login.ts", insertions: 1, deletions: 1 }], insertions: 4, deletions: 3, turn: { before: "a1", after: "b2", excluded: [] } } }],
  ["source s1 review-file", { ok: true, contents: { before: BEFORE, after: AFTER, hunks: [{ id: "h1", header: "@@ -3,4 +3,5 @@" }] } }],
  ["source s1 files", { ok: true, list: { files: ["README.md", "package.json", "docs/login-flow.png", "src/app.tsx", "src/auth/login.ts", "src/auth/login.test.ts", "src/auth/session.ts", "src/settings/theme.ts"], truncated: false, ignored: [], marks: { files: {}, folders: {} } } }],
  ["source s1 find", { ok: true, found: ["src/auth/login.ts", "src/auth/login.test.ts"] }],
  ["browse ~", { ok: true, path: "/Users/ada", up: "/Users", truncated: false, entries: [
    { name: "Desktop", folder: true, path: "/Users/ada/Desktop" },
    { name: "Documents", folder: true, path: "/Users/ada/Documents" },
    { name: "Downloads", folder: true, path: "/Users/ada/Downloads" },
    { name: "website", folder: true, path: "/Users/ada/Code/website" },
    { name: "notes.md", folder: false, path: "/Users/ada/notes.md" },
    { name: "Q3 report.pdf", folder: false, path: "/Users/ada/Q3 report.pdf" },
  ] }],
  ["jobs s1 history", { ok: true, history: [{ label: "pnpm dev", startedAt: Date.now() - 40 * 60_000, endedAt: null, status: "running" }, { label: "pnpm test --watch", startedAt: Date.now() - 90 * 60_000, endedAt: Date.now() - 80 * 60_000, status: "stopped" }] }],
  ["jobs s1 servers", { ok: true, servers: ["http://localhost:5173", "http://localhost:3000"] }],
  ["shell s1 output", { ok: true, running: true, output: " RUN  v2.1.4 /Users/ada/brigadier\n\n ✓ src/auth/session.test.ts (4)\n ✓ src/auth/token.test.ts (7)\n ❯ src/auth/login.test.ts (3)\n   × logs in\n\nTest Files  1 failed | 2 passed (3)" }],
  ["fork s1 --latest", { ok: true, at: "t1", worktree: "snapshot", default: "worktree", agent: "claude", fingerprint: "f1" }],
  ["rewind s1", { ok: true, restore: true, paths: ["src/auth/login.ts", "src/auth/login.test.ts"], hand: [], leftOut: [], nested: [], stale: [], commits: false }],
];

// `-screen pr` and `pr-merged`: PR #12 as the host reads it, open with a check running, or merged.
function samplePr(merged: boolean) {
  const t = Date.now();
  const min = (n: number) => t - n * 60_000;
  const comments = [
    { id: "c1", author: "ada", path: null, line: null, body: "Waits for the redirect before it checks the user, so the test no longer races the page.", atMs: min(50), url: null, node: "n1" },
    { id: "c2", author: "grace", path: "src/auth/login.test.ts", line: 4, body: "Could this wait for the URL instead of a fixed time?", atMs: min(30), url: null, node: "n2", thread: "t1" },
  ];
  const commits = [{ sha: "b".repeat(40), message: "Wait for the redirect", author: "ada", atMs: min(55) }, { sha: "c".repeat(40), message: "Use the test password", author: "ada", atMs: min(52) }];
  return {
    commits, id: "p12", number: 12, title: "Wait for the redirect in the login test", url: "https://github.com/octo/app/pull/12", repo: "octo/app", head: "a".repeat(40), host: "GitHub",
    state: merged ? "merged" : "open", status: merged ? "merged" : "checks_running", blockers: null, branch: "fix/login-redirect", base: "main", openedBy: "ada",
    openedAtMs: min(60), checkedAtMs: t, problem: null, events: [], additions: 12, deletions: 3, files: 2, commitCount: 2, mergeState: merged ? null : "unstable", onBranch: false,
    body: "The login test failed on CI because it checked the user before the redirect finished.\n\n- Wait for `/home` before the check\n- Use the test password", comments,
    checks: [
      { id: "k1", name: "test (ubuntu)", state: merged ? "passed" : "running", durationMs: merged ? 94_000 : null, logTail: null, url: null },
      { id: "k2", name: "lint", state: "passed", durationMs: 31_000, logTail: null, url: null },
      { id: "k3", name: "typecheck", state: "passed", durationMs: 52_000, logTail: null, url: null },
    ],
    reviewers: [{ login: "grace", state: merged ? "approved" : "commented" }, { login: "linus", state: "requested" }],
    timeline: [
      { kind: "commits", id: "e1", atMs: min(55), actor: "ada", commits },
      { kind: "comment", id: "c1", atMs: min(50), actor: "ada" },
      { kind: "requested", id: "e2", atMs: min(45), actor: "ada", who: ["grace", "linus"] },
      { kind: "review", id: "r1", atMs: min(30), actor: "grace", state: "commented", was: null, said: false, threads: [{ id: "t1", path: "src/auth/login.test.ts", resolved: false, outdated: false, comments: ["c2"] }] },
      ...(merged ? [{ kind: "review", id: "r2", atMs: min(10), actor: "grace", state: "approved", was: null, said: false, threads: [] }, { kind: "merged", id: "e3", atMs: min(5), actor: "ada", sha: "d".repeat(40), base: "main" }] : []),
    ],
    ref: "github.com/octo/app#12", node: "pr12", viewer: "ada", canEdit: true, authored: true, pending: null, autoMerge: null,
  };
}

export function loadSheets(screen: string) {
  const pr = screen.startsWith("pr") ? samplePr(screen === "pr-merged") : null;
  canned.reply = (args) => (pr && args[0] === "host" && args[2] === "view" ? { ok: true, pr } : REPLIES.find(([at]) => args.join(" ").startsWith(at))?.[1]);
  const s1 = lists.get().rows[0]!;
  const extra = {
    background: [{ pid: 4242, start_us: (Date.now() - 40 * 60_000) * 1000, started: Date.now() - 40 * 60_000, label: "pnpm dev", ports: [5173], apps: [] }],
    plan: [{ text: "Reproduce the failing login test", status: "completed" }, { text: "Fix the password check in login.ts", status: "in_progress" }, { text: "Run the whole suite", status: "pending" }],
  };
  // s1's workers (`-screen workers`): at work, waiting, paused and done.
  const worker = (id: string, title: string, kind: string, word: string, ago: number) =>
    ({ ...row(id, title, "p1", null, ago), worker: { parent: "s1", root: "s1", depth: 1, brief: "", started: Date.now() - ago * 60_000, kind, word, ended: kind === "done" ? Date.now() - 60_000 : null, model: "", receipt: "" } }) as Row;
  const team = [
    worker("w1", "Outline review of the sync plan", "working", "Working", 3),
    worker("w2", "Fix the flaky login redirect test", "working", "Working", 7),
    worker("w3", "Write the release notes for 1.4", "paused", "Paused", 12),
    worker("w4", "Audit", "needsYou", "Needs you", 20),
    worker("w5", "Rename the settings keys", "done", "Finished", 40),
  ];
  lists.set({ ...lists.get(), rows: [{ ...s1, ...extra } as Row, ...lists.get().rows.slice(1), ...team] });
  const open = thread.get()!;
  if (open.session) thread.set({ ...open, session: { ...open.session, items: [...open.session.items, ...(shell.items as Item[])] } });
  const at = { id: "s1" };
  if (screen === "menu") setTimeout(() => sessionMenu("s1"), 1500);
  if (screen === "changes") sheet.set({ ...at, kind: "changes", file: FILE });
  if (screen === "files") sheet.set({ ...at, kind: "files" });
  if (screen === "file") sheet.set({ ...at, kind: "files", file: FILE.path });
  if (screen === "mac-files") sheet.set({ ...at, kind: "files", mac: "~" });
  if (screen === "background") sheet.set({ ...at, kind: "background" });
  if (screen === "shell-output") sheet.set({ ...at, kind: "shell", cmd: "c-sh2", command: "pnpm test" });
  if (screen === "tabs") {
    // s1's tabs on the computer, as Rust pushes them with its thread.
    const now = thread.get()!;
    const tab = (id: string, kind: string, target?: string, driver?: string, at?: number) => ({ id, kind, target, driver, at });
    const tabs = {
      open: [tab("b1", "browser", "http://localhost:5173/login", "s1"), tab("m1", "mockups"), tab("t1", "terminal"), tab("t2", "terminal"), tab("p1", "pr", "12"), tab("f1", "file", "src/auth/login.test.ts"), tab("d1", "device")],
      closed: [tab("b2", "browser", "http://localhost:5173/signup-with-a-much-longer-path?next=/settings", undefined, Date.now() - 2 * 60_000)],
    };
    if (now.session) thread.set({ ...now, session: { ...now.session, approvals: [], questions: [], tabs } });
    sheet.set({ ...at, kind: "tabs" });
  }
  if (screen === "workers") {
    // No card in the composer's place, so it shows when the sheet goes.
    const now = thread.get()!;
    if (now.session) thread.set({ ...now, session: { ...now.session, approvals: [], questions: [] } });
    sheet.set({ ...at, kind: "workers" });
  }
  if (pr) sheet.set({ ...at, kind: "pr", pr: { number: 12, title: pr.title, state: pr.state as "open", health: "running", failed: 0, url: pr.url } });
  if (screen === "plan") sheet.set({ ...at, kind: "plan" });
  if (screen === "fork") sheet.set({ ...at, kind: "fork" });
  if (screen === "rewind") sheet.set({ ...at, kind: "rewind", cid: "c1", text: "The login test fails on CI, can you fix it?" });
}

/** `-screen composer-…`: the composer as it looks, drawn as if connected; null otherwise. */
export const composerSample = Link.screen?.startsWith("composer-") ? Link.screen : null;

const GROUPS: ModelGroup[] = [
  {
    provider: "claude",
    label: "Claude Code",
    mark: null,
    models: [
      { id: "opus", name: "Opus 5.5", efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "high", fast: "Faster output at a higher cost" },
      { id: "sonnet", name: "Sonnet 5.5", efforts: ["low", "medium", "high"], defaultEffort: "medium" },
      { id: "haiku", name: "Haiku 5.5", efforts: [] },
    ],
  },
];
const IMAGE = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAIAAABvFaqvAAAFOElEQVR42g3MsQpuUAAA4Ps4d7FYLBaLxWKxnIGSFIOBkhSDW0ckokiUIlGnSNQppZRSHuv+3wN8f/6CjwAvCR4K3DS4GHCyAHPg4MEmgAUAJIFZAaMGegN0FmgdUHugDEARgiwBSQ6iCsAW/PvzV/wI8SXFhxJvWrwY8WRFzIkHL26CuAARSeKsiKMm9obYWWLriLUnloFYhGKWiEkuRpUIW/EXyR8hv6T8UPJNyxcjn6yMOfng5U2QFyAjSZ4VedTk3pA7S24dufbkMpCLUM4SOcnlqJJhK/8i9SPUl1QfSr1p9WLUk1Uxpx68ugnqAlQkqbOijpraG2pnqa2j1p5aBmoRqlmiJrkaVSps1V+kf4T+kvpD6TetX4x+sjrm9IPXN0FfgI4kfVb0UdN7Q+8svXX02tPLQC9CPUv0JNejSoet/ouMjzBe0ngo46aNizFO1sCccfDGJhgLMJBkzIoxakZvGJ1ltI5Re0YZGEVoZImR5EZUGbA1fpH5EeZLmg9l3rR5MebJmpgzD97cBHMBJpLMWTFHzewNs7PM1jFrzywDswjNLDGT3IwqE7bmL7I/wn5J+6Hsm7Yvxj5ZG3P2wdubYC/ARpI9K/ao2b1hd5bdOnbt2WVgF6GdJXaS21Flw9b+Re5HuC/pPpR70+7FuCfrYs49eHcT3AW4SHJnxR01tzfcznJbx609twzcInSzxE1yN6pc2Lq/yP8I/yX9h/Jv2r8Y/2R9zPkH72+CvwAfSf6s+KPm94bfWX7r+LXnl4FfhH6W+EnuR5UPW/8XBR8RvGTwUMFNBxcTnGyAueDgg00IFhAgKZiVYNSC3gg6K2idoPaCMgiKMMiSIMmDqApgG/wi+BHwJeFDwZuGFwNPFmIOHjzcBLgAiCQ4K3DUYG/AzoKtA2sPlgEsQpglMMlhVEHYwl8Uf0T8kvFDxTcdX0x8sjHm4oOPNyFeQIykeFbiUYt7I+6suHXi2ovLIC7COEviJI+jKoZt/IvSj0hfMn2o9KbTi0lPNsVcevDpJqQLSJGUzko6amlvpJ2Vtk5ae2kZpEWYZkma5GlUpbBNf1HxEcVLFg9V3HRxMcXJFpgrDr7YhGIBBZKKWSlGreiNorOK1ilqryiDogiLLCmSvIiqArbFL6o+onrJ6qGqm64upjrZCnPVwVebUC2gQlI1K9WoVb1RdVbVOlXtVWVQFWGVJVWSV1FVwbb6Rc1HNC/ZPFRz083FNCfbYK45+GYTmgU0SGpmpRm1pjeazmpap6m9pgyaImyypEnyJqoa2Da/qPuI7iW7h+puuruY7mQ7zHUH321Ct4AOSd2sdKPW9UbXWV3rdLXXlUFXhF2WdEneRVUH2+4XDR8xvOTwUMNNDxcznOyAueHgh00YFjAgaZiVYdSG3hg6a2idofaGMhiKcMiSIcmHqBpgO/yi6SOml5wearrp6WKmk50wNx38tAnTAiYkTbMyjdrUG1NnTa0z1d5UBlMRTlkyJfkUVRNsp1+EPgK9JHoodNPoYtDJIsyhg0ebgBaAkIRmBY0a6g3UWah1UO2hMkBFiLIEJTmKKgRb9IvWj1hfcn2o9abXi1lPdsXcevDrJqwLWJG0zso6amtvrJ21ts5ae2sZrEW4Zsma5GtUrbBdf9H+EftL7g+13/R+MfvJ7pjbD37fhH0BO5L2WdlHbe+NvbP21tlrby+DvQj3LNmTfI+qHbb7L8IfgV8SPxS+aXwx+GQx5vDB403AC8BIwrOCRw33Bu4s3Dq49nAZ4CLEWYKTHEcVhi3+9x+XVoHuRE2ECAAAAABJRU5ErkJggg==";

/**
 * The composer's screens over the sample thread: `composer-empty`; `composer-typing`, words with a tool's chip;
 * `composer-queue`, a turn running and two messages waiting; `composer-files`, an image's tile and a file's;
 * `composer-model`, the model menu open; `composer-night`, Overnight's night; `composer-shell`, a `!` command typed;
 * `composer-chips`, a diff comment and a Fix with agent waiting over the field.
 */
export function loadComposerSample(name: string) {
  loadSample(false);
  // The thread's waiting approval takes the composer card's place (Cards.tsx): these screens show the composer.
  const shown = thread.get();
  if (shown?.session) thread.set({ ...shown, session: { ...shown.session, approvals: [], questions: [] } });
  const mac = forMac();
  mac.models.keep(GROUPS);
  const queue = name === "composer-queue" ? { paused: false, items: [{ id: "q1", text: "Then update the changelog" }, { id: "q2", text: "And add a test for the expired session" }] } : null;
  const s1 = { ...row("s1", "Fix the failing login test", "p1", name === "composer-queue" ? "working" : null, 2), model: "opus", effort: "high", fast: true, levels: ["ask", "auto", "full"], level: "auto", running: queue !== null, steer: true, queue } as Row;
  if (name === "composer-night") Object.assign(s1, { overnight: { state: "night", since: Date.now() - 134 * 60_000, step: "try" } });
  lists.set({ ...lists.get(), rows: [s1, ...lists.get().rows.slice(1)] });
  if (name === "composer-shell") mac.drafts.keepDraft(mac.run, "s1", { parts: ["!pnpm test"], attachmentIds: [] });
  if (name === "composer-chips") {
    const comment = { id: "c1", path: "src/auth/login.ts", side: "additions", start: 12, end: 14, excerpt: "if (password === user.password) {", text: "Compare the hashes, not the passwords" };
    const fix = { id: "f1", kind: "run", run: "CI / test", failed: "login.test.ts › logs in" };
    canned.reply = (args) => (args.join(" ") === "chips s1" ? { ok: true, chips: [{ kind: "comment", id: "k1", on: "review", comment }, { kind: "agent", id: "k2", key: "run:ci", pr: null, chip: fix, text: "" }] } : undefined);
  }
  if (name === "composer-typing") mac.drafts.keepDraft(mac.run, "s1", { parts: ["Find out why the login test fails on CI, then fix it ", { kind: "command", id: "research", type: "tool", label: "/research" }, " "], attachmentIds: [] });
  if (name === "composer-files") {
    keepImage("s1", "a1", IMAGE);
    mac.files.owners.set(
      new Map([
        [
          "s1",
          {
            all: new Map([
              ["a1", { id: "a1", name: "login-error.png", mime: "image/png", state: "ready" as const }],
              ["a2", { id: "a2", name: "Release notes.pdf", mime: "application/pdf", state: "ready" as const }],
            ]),
            tiles: ["a1", "a2"],
          },
        ],
      ]),
    );
    mac.drafts.keepDraft(mac.run, "s1", { parts: ["What's wrong in this screenshot?"], attachmentIds: ["a1", "a2"] });
  }
}

// `-screen <name>` opens one screen with sample data and no network, for simulator screenshots.
export const sample = Link.screen;
// `-screen thread-offline`, `sessions-offline`: its computer offline; keyed as the sample's rows are ("").
export const offline = !!sample?.endsWith("-offline");
export const SAMPLE_MAC: Mac = { pk: offline ? "" : "sample", name: "MacBook Pro", device: "", addresses: [] };
export const SAMPLE_MACS = sample === "computers" ? [SAMPLE_MAC, { ...SAMPLE_MAC, pk: "win", name: "Windows PC" }, { ...SAMPLE_MAC, pk: "mini", name: "Mac mini" }] : [SAMPLE_MAC];
/** `-screen power-full`: Full access's confirm over the sample thread (`-screen powers`), with sample args. */
export const POWER_SHEETS: Record<string, Power> = {
  "power-full": { ...FULL_ACCESS, args: ["level", "s1", "full", "--op", "o1"] },
};
export const powers = sample === "powers" || (sample !== null && sample in POWER_SHEETS);
export function sampleAt(): At {
  if (sample === "finishing") return { at: "finishing", check: "042917" };
  if (sample === "connected") return { at: "connected", mac: SAMPLE_MAC };
  if (composerSample) {
    loadComposerSample(composerSample);
    return { at: "mac", mac: SAMPLE_MAC };
  }
  if (sample === "computers") {
    loadComputers();
    return { at: "mac", mac: SAMPLE_MAC };
  }
  if (sample === "thread-a2ui") {
    loadSample();
    const open = thread.get();
    if (open?.session) thread.set({ ...open, session: { ...open.session, items: a2ui.items as Item[], approvals: [], questions: [] } });
    return { at: "mac", mac: SAMPLE_MAC };
  }
  // Brigadier Unlimited's page; its price and purchase are StoreKit's own, from the test file Xcode runs the app with.
  if (sample === "unlimited") {
    loadSample();
    plan.set({ places: { sample: { state: "on", until: 0, used: 1, of: 3 } } });
    settingsAsk.set({ at: { page: "unlimited" } });
    return { at: "mac", mac: SAMPLE_MAC };
  }
  if (sample === "sessions" || sample === "thread" || sample === "markdown" || powers || SHEETS.includes(sample!)) {
    loadSample(powers, sample === "markdown");
    if (SHEETS.includes(sample!)) loadSheets(sample!);
    return { at: "mac", mac: SAMPLE_MAC };
  }
  if (sample?.startsWith("thread-board-")) {
    loadSample();
    loadBoard(sample);
    return { at: "mac", mac: SAMPLE_MAC };
  }
  // What a thread with no rows shows when it's gone or its computer is offline, and the list with none while offline.
  if (sample === "thread-missing" || sample === "thread-offline") {
    loadSample();
    thread.set({ id: "s1", status: sample === "thread-missing" ? "missing" : "loading", session: null });
    return { at: "mac", mac: SAMPLE_MAC };
  }
  if (sample === "sessions-offline") return { at: "mac", mac: SAMPLE_MAC };
  if (sample?.startsWith("notice-")) return { at: "notice", problem: sample.slice(7) as Problem };
  if (sample === "scan" || sample === "code") return { at: sample };
  if (sample === "help") return { at: "help", back: { at: "connect" } };
  if (sample === "loading") return { at: "loading" };
  if (sample === "connect") return { at: "connect" };
  return { at: "welcome" };
}
