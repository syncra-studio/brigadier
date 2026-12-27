// What the Cards page's stand-in says of this computer: its agents and logins, browsers, phone and shell. Changes last until the page is loaded again.
import type { Agent, SwitchAgent } from "../../../shared/accounts";
import { later, onRun } from "./demo-daemon";

const HOUR = 3_600_000;
const models = (letter: string) => [{ id: `model-${letter}`, name: `Model ${letter.toUpperCase()}`, local: false, default: true, efforts: ["low", "medium", "high"], default_effort: "medium", images: true }];
const agent = (letter: string, more: Partial<Agent> = {}): Agent => ({
  name: `agent-${letter}`, label: `Agent ${letter.toUpperCase()}`, install: true, sign_in: "Sign in", mark: null, enabled: true, update: "agent update", models_off: [], setup: null,
  path: `/usr/local/bin/agent-${letter}`, version: "2.4.0", latest: "2.4.0", outdated: false, signed_in: true, how: "subscription", plan: "pro", models: models(letter), ...more,
});
/** One of A's models is going away. */
const OLD = { ...models("old")[0]!, name: "Model Old", default: false, retiring: { at: Date.now() + 14 * 24 * HOUR, to: "model-a" } };
let AGENTS: Agent[] = [agent("a", { outdated: true, latest: "2.5.0", models: [...models("a"), OLD] }), agent("b"), agent("c", { signed_in: false, how: null, plan: null, models: [] })];
onRun("agents", () => ({ agents: AGENTS }));
/** Changes what is known of one agent. */
export const putAgent = (name: string, facts: Partial<Agent>): void => void (AGENTS = AGENTS.map((each) => (each.name === name ? { ...each, ...facts } : each)));
// An agent's own install or sign-in: it runs a while, then ends well.
const setup = (action: "install" | "sign-in" | "update", more: object = {}) => ({ id: "run-1", action, running: true, code: null, signal: null, code_page: null, reason: null, ...more });
onRun("setup", ([, name = "", action = ""]) => {
  if (action === "close") putAgent(name, { setup: null });
  else if (action !== "code") {
    const now = setup(action as "install", action === "sign-in" ? { code_page: "https://example.com/device", device_code: "WDJB-MJHT" } : {});
    putAgent(name, { setup: now });
    later(() => AGENTS.some((each) => each.setup === now) && putAgent(name, { setup: { ...now, running: false, code: 0 }, path: `/usr/local/bin/${name}`, ...(action === "sign-in" && { signed_in: true, models: models(name.at(-1)!) }) }), 8_000);
  }
  return {};
});
onRun("sim_devices", () => ({ devices: [] }));
onRun("models", () => ({
  groups: AGENTS.map((each) => ({ provider: each.name, label: each.label, short: each.label, mark: null, unavailable: each.signed_in ? null : "sign-in", models: each.signed_in ? each.models : [], usage: null })),
}));
// A chat with nothing of its own yet: no tabs, files, waiting chips or commands.
let rev = 0;
onRun("tabs", () => ({ rev: ++rev, tabs: [], active: "chat", groups: {} }));
onRun("paths", () => ({ found: {} }));
onRun("attach", () => ({ files: [] }));
onRun("chips", () => ({ chips: [], draft: null }));
onRun("commands", () => ({ commands: [], picks: [] }));
onRun("mention", () => ({ groups: [] }));
onRun("note", () => ({ notes: [] }));
onRun("mods", () => ({ catalog: [], installed: [], projects: [] }));

const login = (id: string, name: string, email: string, used: number) => ({
  id, name, check: { installed: true, signed_in: true, email, plan: "pro", kept_apart: true, how: "subscription", usage: [{ name: "5-hour", used, resets: Date.now() + 2 * HOUR }, { name: "Weekly", used: Math.round(used / 2), resets: Date.now() + 70 * HOUR }] }, limited_until: null, sign_in: null,
});
/** Agent A has two logins, B one that is all there is, C keeps one login only. */
const ACCOUNTS: SwitchAgent[] = [
  { name: "agent-a", label: "Agent A", installed: true, accounts: { vendor: "Agent A", use: "work", now: "work", list: [login("work", "Work", "sam@example.com", 100), login("home", "Home", "sam@home.example", 35)] } },
  { name: "agent-b", label: "Agent B", installed: true, accounts: { vendor: "Agent B", use: "", now: "", list: [login("", "", "sam@example.com", 60)] } },
  { name: "agent-c", label: "Agent C", installed: true, accounts: null },
];
onRun("accounts", () => ({ agents: ACCOUNTS, switch_agents: false, switch_accounts: false }));

// The browser's profiles, and the browsers a sign-in import finds.
let profiles = [{ id: "default", name: "Personal", hue: 6 }, { id: "p-work", name: "Work", hue: 4 }];
let defaultId = "default";
onRun("browser - profiles", (args) => {
  const [what, id = "", value = "", hue] = args.slice(3);
  const made = `p-${Date.now()}`;
  const edit = (facts: object) => (profiles = profiles.map((each) => (each.id === id ? { ...each, ...facts } : each)));
  if (what === "create") profiles = [...profiles, { id: made, name: id, hue: Number(hue) || 1 }];
  if (what === "rename") edit({ name: value });
  if (what === "recolour") edit({ hue: Number(value) });
  if (what === "delete-mark") edit({ deleting: true });
  if (what === "forget") profiles = profiles.filter((each) => each.id !== id);
  if (what === "make-default") defaultId = id;
  return { profiles, defaultId, sessions: {}, sites: {}, profile: made };
});
const source = (key: string, name: string, state: string, more: object = {}) => ({
  key, name, family: "chromium", appPath: "", state, signIns: true, record: null, imports: {}, firstImport: true, emptyProfiles: [],
  profiles: [{ id: "Default", name: "Personal", cookies: 1240, isDefault: true, hasCookies: true, hasHistory: true, hasBookmarks: true, hasPasswords: true, hasWallet: true }, { id: "Profile 1", name: "Work", cookies: 380, isDefault: false, hasCookies: true, hasHistory: true }], ...more,
});
onRun("browser - imports sources", () => ({
  sources: [source("one", "Browser One", "ready", { isDefault: true }), source("two", "Browser Two", "running"), source("three", "Browser Three", "needsFullDiskAccess", { family: "safari" })],
}));
const record = () => ({ atMs: Date.now(), profiles: ["Personal"] });
onRun("browser - imports origins", () => ({ origins: {} }));
onRun("browser - imports read", () => ({ type: "ready", cookies: Array.from({ length: 300 }, (_, n) => ({ n })), left: [], error: null, record: record() }));
onRun("browser - imports place", (words) => {
  const kind = words[6] ?? "";
  const added = { siteData: 58, history: 4210, bookmarks: 96, tabs: 34, permissions: 7, passwords: 41, addresses: 3, cards: 2 }[kind] ?? 0;
  return { kind, found: added, added, already: 0, left: [], error: null };
});
onRun("browser - imports finished", () => ({ record: record() }));

// Pairing a phone: a code, a phone that reads it after a moment, and the user's Allow.
const remote = { on: false, offer: null as object | null, pending: null as object | null, devices: [] as object[] };
const SQUARES = Array.from({ length: 21 * 21 }, (_, n) => ((n * n + 7 * n) % 11 < 5 ? `<rect x="${n % 21}" y="${Math.floor(n / 21)}" width="1" height="1"/>` : "")).join("");
onRun("remote", ([, what]) => {
  if (what === "on" || what === "off") remote.on = what === "on";
  if (what === "offer") {
    const offer = { url: "https://example.com/pair", code: "482 913", svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-1 -1 23 23"><rect x="-1" y="-1" width="23" height="23" fill="Canvas"/>${SQUARES}</svg>`, expires: Date.now() + 300_000 };
    remote.offer = offer;
    later(() => remote.offer === offer && Object.assign(remote, { offer: null, pending: { device: "Sam’s iPhone", check: "482913" } }), 8_000);
  }
  if (what === "allow") remote.devices = [{ id: "phone-1", name: "Sam’s iPhone", model: "iPhone 17", os: "iOS 26", paired: Date.now(), seen: Date.now(), via: null }];
  if (what === "allow" || what === "deny") remote.pending = null;
  return {
    ...remote, port: remote.on ? 4100 : null, addresses: ["192.0.2.10"], name: "Studio", warning: null, awake: false, relay: { on: false, url: null, ready: false, room: null, seen: 0, closed: null },
    push: { on: true, knows_away: true }, tailscale: { installed: false, address: null }, tailscale_on: false, firewall: null, unable: null, announced: true,
  };
});

onRun("browser - imports passwords-file", () => ({ imported: 41, skipped: 3 }));

// Send feedback, which an error's Report opens too: nothing is posted anywhere.
export const DRAFT = { title: "The chart is cut off", body: "The chart is cut off at the right edge." };
export const SENT = { url: "https://github.com/example/tides/issues/12", title: DRAFT.title };
onRun("feedback context", () => ({ system: "macOS 26", app: "Brigadier 1.0", daemon: "running", agent: "Agent A" }));
onRun("feedback prepare", () => ({ drafts: [DRAFT] }));
onRun("feedback account", () => ({ signed_in: true }));
onRun("feedback sign-in", () => ({ state: "code", code: "WDJB-MJHT", url: "https://github.com/login/device" }));
onRun("feedback sign-in wait", () => ({ takes: 6_000 }));
onRun("feedback post", () => SENT);

// What the app's window does for a page: nothing here, said as done. A listener gets its way to stop.
const SHELL: Record<string, (what: string) => Promise<unknown>> = {
  profiles: async (what) => (what === "counts" ? { signIns: 34 } : undefined),
  browserImport: async (what) => (what === "pickPasswordsFile" ? "/srv/passwords.csv" : undefined),
};
window.brigadierShell ??= new Proxy({} as typeof window.brigadierShell, { get: (_, name) => SHELL[String(name)] ?? (String(name).startsWith("on") ? () => () => {} : async () => undefined) });
