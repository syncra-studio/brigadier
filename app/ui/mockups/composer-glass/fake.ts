// Mockup only: space-shape's fake daemon (../space-shape/data.ts's, copied), which also answers onboarding's profile so
// ⌘K mounts, and with `strip` puts the running chat on the computer, so its composer has a strip above it. Not the app.
import { ALL_ROWS } from "../space-shape/data";
import { PROJECTS } from "../spaces/fake";

const PINS = [
  { id: "page:pulls", kind: "page", page: "pulls" },
  { id: "page:scheduled", kind: "page", page: "scheduled" },
];
const MODELS = [{ provider: "claude-code", label: "Claude Code", mark: null, account: null, models: [{ id: "default", name: "Default", efforts: ["low", "medium", "high"], defaultEffort: "medium" }], levels: ["ask", "auto"], level: "auto", held: false }];
const PROFILE = { name: "Sam", intro_version: 1, intro_current: 1, onboarded: true, tour_seen: true, agents: [] };

function answer(args: string[]): object | null {
  const [verb, sub] = args;
  if (verb === "profile") return PROFILE;
  if (verb === "projects") return sub ? {} : { found: [], parent: "/Users/sam/code/" };
  if (verb === "settings") return { settings: {} };
  if (verb === "models") return { groups: MODELS };
  if (verb === "pins") return { rev: 1, pins: PINS };
  if (verb === "tabs") return { rev: 1, active: "chat", tabs: [] };
  if (verb === "panel") return { rev: 1, wrev: 1, width: null, owners: {} };
  if (verb === "draft") return {};
  return null;
}

export function fakeDaemon(strip: boolean) {
  const at = Date.now() - 4 * 60_000;
  const computerUse = { state: "running", app: "Numbers", window: "Invoices 2026", step: "Checking the March totals", path: "", since: at };
  const rows = strip ? ALL_ROWS.map((each) => (each.id === "s1" ? { ...each, computerUse } : each)) : ALL_ROWS;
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
    if (op === "subscribe") return say({ re: id, ok: true, n: 0, rows, projects: PROJECTS });
    const reply = op === "run" ? answer(args) : null;
    say(reply ? { re: id, ok: true, ...reply } : { re: id, ok: false, error: "Not in this mockup" });
  };
  window.postMessage("daemon-port", "*", [port1]);
  say({ status: "running", pid: 1, version: "mockup", build: 0 });
}
