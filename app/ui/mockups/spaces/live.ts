// Mockup only: the real app on a fake daemon that keeps spaces and folders as the engine will (shared/spaces.ts), so
// the sidebar can be tried before the engine is in. `?one` starts with Main alone, as after the update. Not the app.
import "../../src/panel/git";
import "../../src/main";
import type { Folder, Space } from "../../../shared/spaces";
import type { Project, Row } from "../../../shared/rows";
import { IN_WORK, PROJECTS, ROWS, spaceIdOf } from "./fake";

const one = new URLSearchParams(location.search).has("one");
const spaces: Space[] = one ? [{ id: "main", name: "Main" }] : [{ id: "main", name: "Main", icon: "emoji:🏠", colour: 6 }, { id: "work", name: "Work", icon: "emoji:💼", colour: 8 }];
let folders: Folder[] = [];
const projects = new Map<string, Project>(PROJECTS.map((each) => [each.id, { ...each, space: !one && IN_WORK.includes(each.id) ? "work" : "main" }]));
const rows = new Map<string, Row>((ROWS as unknown as Row[]).map((each) => [each.id, { ...each, space: one ? "main" : spaceIdOf(each as never), within: null }]));
let n = 0;

// Rust's rules, as shared/spaces.ts says them: a chat shows in its project's space; a chat out of its folder's reach leaves it.
function settle() {
  for (const row of rows.values()) {
    const space = row.project ? projects.get(row.project)?.space ?? spaces[0]!.id : spaces.some((each) => each.id === row.space) ? row.space : spaces[0]!.id;
    const folder = folders.find((each) => each.id === row.within);
    const within = folder && folder.space === space && (folder.project === null || folder.project === row.project) ? folder.id : null;
    if (row.space !== space || row.within !== within) rows.set(row.id, { ...row, space, within });
  }
}

function act(args: string[]): string | null {
  const [verb, sub, a, b, c] = args;
  if (verb === "space") {
    if (sub === "add") spaces.push(JSON.parse(a!));
    else if (sub === "edit") Object.assign(spaces.find((each) => each.id === a)!, JSON.parse(b!));
    else if (sub === "order") spaces.sort((x, y) => args.indexOf(x.id) - args.indexOf(y.id));
    else if (sub === "delete") {
      if (spaces.length === 1) return "The only space can't be deleted";
      const at = spaces.findIndex((each) => each.id === a);
      const to = spaces[at === 0 ? 1 : at - 1]!.id;
      spaces.splice(at, 1);
      for (const [id, each] of projects) if (each.space === a) projects.set(id, { ...each, space: to });
      for (const [id, each] of rows) if (each.space === a) rows.set(id, { ...each, space: to });
      folders = folders.map((each) => (each.space === a ? { ...each, space: to } : each));
    } else if (sub === "put" && b === "project") projects.set(c!, { ...projects.get(c!)!, space: a });
    else if (sub === "put") rows.set(c!, { ...rows.get(c!)!, space: a });
    else if (sub === "fold") projects.set(a!, { ...projects.get(a!)!, folded: b === "on" });
    else return null;
  } else if (verb === "folder") {
    if (sub === "add") {
      folders.push({ open: true, ...JSON.parse(a!) });
      for (const id of args.slice(3)) rows.set(id, { ...rows.get(id)!, within: JSON.parse(a!).id });
    } else if (sub === "edit") Object.assign(folders.find((each) => each.id === a)!, JSON.parse(b!));
    else if (sub === "move") Object.assign(folders.find((each) => each.id === a)!, JSON.parse(b!));
    else if (sub === "delete") {
      const gone = folders.find((each) => each.id === a)!;
      folders = folders.filter((each) => each !== gone).map((each) => (each.parent === a ? { ...each, parent: gone.parent } : each));
      for (const [id, each] of rows) if (each.within === a) rows.set(id, { ...each, within: gone.parent });
    } else if (sub === "put") for (const id of args.slice(3)) rows.set(id, { ...rows.get(id)!, within: a === "--out" ? folders.find((each) => each.id === rows.get(id)!.within)?.parent ?? null : a! });
    else return null;
  } else return null;
  settle();
  return "";
}

const NEARBY = ["blog", "infra", "design-system", "scripts", "talks"].map((name, at) => ({ path: `/Users/sam/code/${name}`, name, used: at }));
function answer(args: string[]): object | null {
  const [verb, sub] = args;
  if (verb === "projects") return sub === "nearby" ? { repos: NEARBY } : sub === "github" ? { github: { gh: "missing" } } : sub ? {} : { found: [], parent: "/Users/sam/code/" };
  if (verb === "settings") return { settings: {} };
  if (verb === "profile") return { name: "Sam", intro_version: 9, intro_current: 9, onboarded: true, tour_seen: true, agents: [] };
  if (verb === "models") return { groups: [{ provider: "agent", label: "Agent", mark: null, account: null, models: [{ id: "default", name: "Default", efforts: ["medium"], defaultEffort: "medium" }], levels: ["auto"], level: "auto", held: false }] };
  if (verb === "pins") return { rev: 1, pins: [] };
  if (verb === "tabs") return { rev: 1, active: "chat", tabs: [] };
  if (verb === "panel") return { rev: 1, wrev: 1, width: null, owners: {} };
  if (verb === "draft") return {};
  return null;
}

const { port1, port2 } = new MessageChannel();
const say = (frame: object) => {
  const json = new TextEncoder().encode(JSON.stringify(frame));
  const out = new Uint8Array(4 + json.length);
  new DataView(out.buffer).setUint32(0, json.length);
  out.set(json, 4);
  port2.postMessage(out);
};
const whole = () => ({ rows: [...rows.values()], projects: [...projects.values()], spaces, folders });
port2.onmessage = ({ data }: MessageEvent<Uint8Array>) => {
  const { id, op, args = [] } = JSON.parse(new TextDecoder().decode(data.subarray(4)));
  if (op === "subscribe") return say({ re: id, ok: true, n, ...whole() });
  const failed = op === "run" ? act(args) : null;
  if (failed !== null) {
    if (!failed) say({ n: ++n, gone: [], ...whole() });
    return say(failed ? { re: id, ok: false, error: failed } : { re: id, ok: true, rev: n });
  }
  const reply = op === "run" ? answer(args) : null;
  if (!reply) console.info("fake: not answered", op, args.join(" "));
  say(reply ? { re: id, ok: true, ...reply } : { re: id, ok: false, error: "Not in this fake" });
};
window.postMessage("daemon-port", "*", [port1]);
say({ status: "running", pid: 1, version: "fake", build: 0 });
