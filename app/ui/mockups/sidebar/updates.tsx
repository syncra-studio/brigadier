// Mockup only: updates on the real update pill (src/sidebar/updates.tsx), Settings › General and an agent's page. `?upd=`:
//   one | several                   the pill: Brigadier's update alone, or it and two agents'
//   app-available | app-downloading | app-ready | app-waiting    Brigadier's, with two agents' beside it
//   cli-available | cli-updating | cli-updated | cli-failed      Codex's, with Claude Code's beside it
//   skipped                         Brigadier's version skipped (the pill gone, Settings still says it)
// `&library` opens the Library, `&menu` its pill's menu; `&settings` with `#settings/general` or `#settings/providers/codex`.
import claudeMark from "../../../../crates/core/src/adapters/claude/claude.svg?raw";
import codexMark from "../../../../crates/core/src/adapters/codex/codex.svg?raw";

const query = new URLSearchParams(location.search);
const UPD = query.get("upd") ?? "";
const started = Date.now();

const MB = 1_000_000;
const NOTES = [
  "Sessions keep their place in the sidebar after a restart.",
  "The Inbox says what it holds when it is empty.",
  "Faster start on large projects.",
  "Rows tell a question, an approval, a failure and a usage limit apart.",
  "The side panel remembers each view you opened.",
];
const APP = {
  "app-available": { state: "available" },
  "app-downloading": { state: "downloading", percent: 41, transferred: 61 * MB, total: 148 * MB, speed: 6.8 * MB },
  "app-ready": { state: "ready" },
  "app-waiting": { state: "ready", waiting: true },
}[UPD] ?? (UPD === "one" || UPD === "several" || UPD === "skipped" ? { state: "available" } : null);
const app = APP && { current: "0.4.2", version: "0.5.0", waiting: false, size: 148 * MB, notes: NOTES, ...APP };

/** Settings › General's row, the same update as main tells it there. */
const status = !app
  ? { state: "latest" }
  : app.state === "downloading"
    ? { state: "downloading", version: app.version, percent: 41, transferred: 61 * MB, total: 148 * MB, speed: 6.8 * MB }
    : { state: app.state, version: app.version, size: app.size };

const agent = (name: string, label: string, mark: string, changelog: string, more: object = {}) => ({
  name,
  label,
  mark,
  changelog,
  install: true,
  sign_in: "Sign in",
  enabled: true,
  update: `${name} update`,
  models_off: [],
  setup: null,
  path: `/opt/homebrew/bin/${name}`,
  version: "1.0.0",
  latest: "1.0.0",
  outdated: false,
  signed_in: true,
  models: [{ id: "default", local: false, efforts: [] }],
  ...more,
});
const outdated = { version: "0.98.0", latest: "0.99.1", outdated: true };
const run = (more: object) => ({ setup: { id: "r1", action: "update", running: false, code: null, signal: null, code_page: null, reason: null, ...more } });
const codexBy = (state: string) =>
  state === "available" || state === "several"
    ? outdated
    : state === "updating"
      ? { ...outdated, ...run({ running: true, reason: "Downloading codex-aarch64-apple-darwin 0.99.1…" }) }
      : state === "failed"
        ? { ...outdated, ...run({ code: 1, reason: "npm error EACCES: permission denied, rename '/usr/local/lib/node_modules/@openai/codex'" }) }
        : state === "updated"
          ? // Updating at first, then gone through: the pill's check shows for two seconds.
            Date.now() - started < 1500
            ? { ...outdated, ...run({ running: true, reason: "Installing…" }) }
            : { version: "0.99.1", latest: "0.99.1" }
          : {};
/** Agents whose update Update all (or Update) started here: they run from then on. */
const runs = new Set<string>();
export const startRun = (name: string) => runs.add(name);
const cli = UPD.startsWith("cli-") ? UPD.slice(4) : UPD.startsWith("app-") ? "several" : UPD;
/** The agents as Rust checks them, asked again while a run goes. */
export const agents = () =>
  [
    agent("codex", "Codex", codexMark, "https://github.com/openai/codex/releases", codexBy(cli)),
    agent("claude", "Claude Code", claudeMark, "https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md", cli === "one" || cli === "skipped" ? {} : { version: "2.1.4", latest: "2.1.9", outdated: true }),
  ].map((each) => (runs.has(each.name) ? { ...each, ...run({ running: true, reason: `Downloading ${each.name} ${each.latest}…` }) } : each));

localStorage.setItem("skipped-updates", JSON.stringify(UPD === "skipped" ? ["app@0.5.0"] : []));
// Electron's preload stand-in (shim.ts) takes these over its never-answering ones.
let heard: ((update: unknown) => void) | undefined;
Object.assign(window.brigadier!, {
  appUpdate: () => Promise.resolve(app),
  onAppUpdate: (listen: (update: unknown) => void) => void (heard = listen),
  // Download: its bytes start moving.
  downloadUpdate: () => heard?.({ ...app, state: "downloading", percent: 12, transferred: 18 * MB, total: 148 * MB, speed: 7.4 * MB }),
  updateStatus: () => Promise.resolve({ status, channel: "stable", waiting: app?.waiting ?? false, appVersion: "0.4.2" }),
});

const until = (find: () => HTMLElement | null | undefined, then: (found: HTMLElement) => void) => {
  const look = () => {
    const found = find();
    if (found) then(found);
    else setTimeout(look, 50);
  };
  look();
};
/** The Library opened from the foot's own button, then its pill's menu from the pill. */
export function openUpdates() {
  if (!query.has("library")) return;
  until(
    () => document.querySelector<HTMLElement>('button[aria-label^="Library"]'),
    (button) => {
      button.click();
      if (query.has("menu")) until(() => document.querySelector<HTMLElement>(".library-rail .bar-item button"), (pill) => pill.click());
    },
  );
}
