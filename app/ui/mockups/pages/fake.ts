// Mockup only: the pages' fake data and a fake daemon that answers what the real sidebar, pages and rows ask. Not the app.
import type { Project } from "../../../shared/rows";
import type { ModItem } from "../../../shared/mods";
import type { Entry, Item } from "../../src/settings/plugins";
import type { SessionRow } from "../../src/sidebar/words";

const github = (login: string) => ({ github: true, logins: [{ login, sees: true }, { login: "studio-bot", sees: false }] });
// Ledger wears tile 7, pink: the window's ground takes its tint (frame-ground).
export const PROJECTS: Project[] = [
  { id: "ledger", name: "Ledger", folder: "/Users/sam/code/ledger", icon: "tag:7", trusted: true, setup: "pnpm install\ncp ../.env.local .env.local", background: "pnpm dev --port $PORT", setup_minutes: 10, include: [".env.local", "config/secrets.json"], added: 0, branch_prefix: "sam/", github_account: "sam-dev", github: github("sam-dev"), browser_profile: "work" },
  { id: "shop", name: "shop", folder: "/Users/sam/code/shop", kind: "folder", icon: "tag:4", trusted: true, setup: "for repo in api web worker; do (cd $repo && pnpm install); done", setup_minutes: 15, include: ["api/.env"], added: 1, github_account: "sam-dev", github: github("sam-dev") },
  { id: "atlas", name: "Atlas", folder: "/Users/sam/code/atlas", trusted: true, setup: "", include: [], added: 2 },
  { id: "orbit", name: "Orbit", folder: "/Users/sam/code/orbit", trusted: null, setup: "", include: [], added: 3 },
];
export const SHOP_REPOS = ["api", "web", "worker"];

const now = Date.now();
const row = (id: string, title: string, project: string, hoursAgo: number, state = "idle") =>
  ({ id, title, project, state, reason: null, mark: state === "running" ? "working" : "none", resets: null, sent: 0, finished: 0, backend: "agent", updated: now - hoursAgo * 3_600_000, items: 4, error: null }) as unknown as SessionRow;
export const ROWS = [
  row("s1", "Split invoice export", "ledger", 0.2, "running"),
  row("s2", "Fix flaky sign-in test", "ledger", 2),
  row("s3", "Dark mode for settings", "ledger", 5),
  row("s4", "Rewrite onboarding copy", "ledger", 9),
  row("s5", "Refresh dependencies", "ledger", 30),
  row("s6", "Cart totals on mobile", "shop", 3),
];

// The agents' marks the rows' "Works with" draws: the POC's three adapters.
export const MARKS: Record<string, string | null> = { "Claude Code": null, Codex: null, OpenCode: null };
const AGENTS = Object.keys(MARKS);

const item = (key: string, kind: Item["kind"], name: string, detail: string, more: Partial<Item> = {}) =>
  ({ key, kind, name, detail, description: "", on: true, scope: { all: true }, agents: AGENTS, status: null, sign_in: null, signed_in: null, note: null, ...more }) as Item;
export const ITEMS: Item[] = [
  item("github", "server", "GitHub", "https://api.githubcopilot.com/mcp", { catalog: "github", description: "Triage PRs, issues and CI runs" }),
  item("figma", "server", "Figma", "https://mcp.figma.com/mcp", { catalog: "figma", description: "Create designs, ship to code", status: "needs_sign_in", sign_in: "brigadier", signed_in: false }),
  item("linear", "server", "Linear", "https://mcp.linear.app/mcp", { catalog: "linear", description: "Issues, projects and cycles", sign_in: "brigadier", signed_in: true, status: "signed_in" }),
  item("notion", "server", "Notion", "https://mcp.notion.com/mcp", { catalog: "notion", description: "Create docs, tasks, databases", on: false }),
  item("team-docs", "server", "team-docs", "npx team-docs-mcp", { scope: { projects: ["ledger"] }, status: "cant_reach" }),
  item("sentry", "server", "Sentry", "https://mcp.sentry.dev/mcp", { catalog: "sentry", description: "Inspect errors and issues", scope: { projects: ["ledger", "atlas"] } }),
  item("linear-triage", "skill", "linear-triage", "~/.agents/skills/linear-triage", { with: "linear", description: "Sorts new issues and files them" }),
  item("notion-skillset", "skill", "Notion skillset", "~/.agents/skills/notion", { set: "notion", catalog: "notion", description: "4 skills · came with Notion" }),
  item("brand-voice", "skill", "brand-voice", "~/.agents/skills/brand-voice", { description: "Keep copy in our brand voice", on: false }),
  item("release-notes", "skill", "release-notes", "ledger/.agents/skills/release-notes", { scope: { projects: ["ledger"] }, description: "Release notes from merged PRs" }),
  item("db-migrations", "skill", "db-migrations", "ledger/.agents/skills/db-migrations", { scope: { projects: ["ledger"] }, description: "Write safe Postgres migrations" }),
];

const entry = (id: string, name: string, category: string, line: string, more: Partial<Entry> = {}) => ({ id, kind: "server", name, category, line, maker: name, about: "", ...more }) as unknown as Entry;
export const LINEAR = entry("linear", "Linear", "Project management", "Issues, projects and cycles for your agents.", {
  about: "Agents can find and file issues, move them along and read your projects and cycles.",
  website: "https://linear.app",
  privacy: "https://linear.app/privacy",
  url: "https://mcp.linear.app/mcp",
  skills: [{ name: "linear-triage", skill: "linear-triage", line: "Sorts new issues and files them" }],
} as Partial<Entry>);
export const CATALOG: { title: string; entries: Entry[] }[] = [
  { title: "Popular", entries: [entry("atlassian", "Atlassian", "", "Jira, Confluence and Compass"), entry("dropbox", "Dropbox", "", "Find, save and share files"), entry("canva", "Canva", "", "Create, review, edit designs"), entry("slack", "Slack", "", "Search, read and send messages"), entry("vercel", "Vercel", "", "Build and deploy apps"), entry("stripe", "Stripe", "", "Accept payments, grow revenue")] },
  { title: "Productivity", entries: [entry("airtable", "Airtable", "", "Query and update your bases"), entry("clickup", "ClickUp", "", "Search and update your workspace"), entry("todoist", "Todoist", "", "Plan, sort and finish tasks"), entry("notion", "Notion", "", "Create docs, tasks, databases")] },
  { title: "Developer Tools", entries: [entry("supabase", "Supabase", "", "Manage and query databases"), entry("cloudflare", "Cloudflare", "", "Work with your Cloudflare account"), entry("netlify", "Netlify", "", "Create, deploy and manage sites"), entry("posthog", "PostHog", "", "Product analytics and flags")] },
];

const mod = (id: string, name: string, line: string, more: Partial<ModItem> = {}): ModItem => ({ id, name, line, about: "", version: "1.4.0", tier: "first_party", maker: "Brigadier", installed: true, on: true, scope: { all: true }, status: "ready", ...more });
export const MODS: ModItem[] = [
  mod("voice", "Voice", "Dictate prompts on this Mac", { global: true, disk_bytes: 549_000_000, path: "mods/voice", about: "Dictate prompts with on-device speech recognition. Hold the mic in the composer and talk. Speech is turned into text on this Mac, so nothing you say leaves it." }),
  mod("computer-use", "Computer Use", "Agents drive your Mac's apps", { global: true }),
  mod("simulators", "Simulators", "iOS and Android devices for agents", { installed: false, on: false, status: "missing" }),
  mod("connections", "Phone Connections", "Chats on your iPhone", { global: true }),
];

// Rust's `settings` and browser profiles, as far as the rows read them.
const PROFILES = [
  { id: "default", name: "Personal", hue: 210 },
  { id: "work", name: "Work", hue: 330 },
];
const MODELS = [{ provider: "claude-code", label: "Claude Code", mark: null, account: null, models: [{ id: "default", name: "Default", efforts: ["low", "medium", "high"], defaultEffort: "medium" }], levels: ["ask", "auto"], level: "ask", held: false }];

function answer(args: string[]): object | null {
  const [verb, sub] = args;
  if (verb === "projects" && sub === "inspect") return { check: { kind: "folder", repos: SHOP_REPOS } };
  if (verb === "projects") return {};
  if (verb === "settings") return { settings: { branch_prefix: "brigadier/" } };
  if (verb === "browser" && args[2] === "profiles") return { profiles: PROFILES, default: "default", profile: "default" };
  if (verb === "models") return { groups: MODELS };
  if (verb === "pins") return { pins: [] };
  if (verb === "tabs") return { rev: 1, active: "chat", tabs: [] };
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
