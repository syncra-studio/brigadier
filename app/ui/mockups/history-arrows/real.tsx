// The real titlebar (Back, Forward, the swipe's chip), sidebar and tab bar outside Electron, on a fake daemon that keeps
// three chats, two projects and each place's tabs in memory and answers `subscribe` and `tabs …`. Not the app.
import "./shim";
import "../../src/settings/pages";
import { type ReactNode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import "./mockup.css";
import { SidebarProvider } from "../../src/components/sidebar";
import { useHomeDraft } from "../../src/home/start";
import { notesPageOf } from "../../src/notes/route";
import { useProjects } from "../../src/projects/projects";
import { prPageOf } from "../../src/pull-requests/route";
import { TitlebarNav } from "../../src/shell/titlebar";
import { HOME, TAB_KINDS, type Tab, useTabs } from "../../src/shell/tab-store";
import { TabBar } from "../../src/shell/tab-bar";
import { AppSidebar } from "../../src/sidebar/sidebar";
import type { SessionRow } from "../../src/sidebar/words";

const PROJECTS = [
  { id: "brigadier", name: "brigadier" },
  { id: "website", name: "website" },
];
const now = Date.now();
const row = (id: string, title: string, project: string, hoursAgo: number) =>
  ({ id, title, project, state: "idle", reason: null, mark: "none", resets: null, sent: 0, finished: 0, backend: "agent", updated: now - hoursAgo * 3_600_000, items: 4, error: null }) as unknown as SessionRow;
const ROWS = [row("s1", "Relay timeouts", "brigadier", 1), row("s2", "Onboarding sound", "brigadier", 5), row("s3", "Landing copy", "website", 9)];

let made = 0;
const tab = (kind: Tab["kind"], target?: string): Tab => ({ id: `t${made++}`, kind, opener: "chat", target });
const places = new Map<string, { rev: number; active: string; tabs: Tab[] }>([
  ["s1", { rev: 1, active: "chat", tabs: [tab("file", "crates/relay/src/link.rs"), tab("terminal", "dev")] }],
  ["s2", { rev: 1, active: "chat", tabs: [tab("note", "n1")] }],
]);

function fakeDaemon() {
  const { port1, port2 } = new MessageChannel();
  const say = (frame: object) => {
    const json = new TextEncoder().encode(JSON.stringify(frame));
    const out = new Uint8Array(4 + json.length);
    new DataView(out.buffer).setUint32(0, json.length);
    out.set(json, 4);
    port2.postMessage(out);
  };
  const tabs = (args: string[]): object => {
    const [owner, verb, id] = args as [string, string?, string?];
    const at = places.get(owner) ?? { rev: 0, active: "chat", tabs: [] };
    places.set(owner, at);
    if (verb === "select" && id) at.active = id;
    if (verb === "close" && id) {
      at.tabs = at.tabs.filter((each) => each.id !== id);
      if (at.active === id) at.active = "chat";
    }
    if (verb === "open") {
      const made = tab(args[2] as Tab["kind"], args[3]);
      at.tabs.push(made);
      at.active = made.id;
    }
    if (verb) at.rev += 1;
    return { rev: at.rev, active: at.active, tabs: at.tabs };
  };
  port2.onmessage = ({ data }: MessageEvent<Uint8Array>) => {
    const { id, op, args = [] } = JSON.parse(new TextDecoder().decode(data.subarray(4)));
    if (op === "subscribe") return say({ re: id, ok: true, n: 0, rows: ROWS, projects: PROJECTS.map((each, at) => ({ ...each, folder: `/code/${each.id}`, trusted: true, setup: "", include: [], added: at })) });
    if (op === "run" && args[0] === "tabs") return say({ re: id, ok: true, ...tabs(args.slice(1)) });
    say({ re: id, ok: false, error: "Not in this mockup" });
  };
  window.postMessage("daemon-port", "*", [port1]);
  say({ status: "running", pid: 1, version: "mockup", build: 0 });
}

/** The page under the tab bar, named: which chat or draft, and which of its tabs. */
function Where({ owner, title }: { owner: string; title: string }) {
  const { tabs, active } = useTabs(owner);
  const open = tabs.find((each) => each.id === active);
  return (
    <div className="m-auto flex flex-col items-center gap-1 text-center">
      <div className="text-lg font-medium">{title}</div>
      <div className="text-sm text-muted-foreground">{open ? `${TAB_KINDS[open.kind].name}: ${open.target ?? ""}` : "Chat"}</div>
      <div className="mt-3 text-xs text-faint-foreground">Click about, change tabs, then try ← →, ⌘[ ⌘], or a two-finger swipe.</div>
    </div>
  );
}

function Page() {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const changed = () => setHash(window.location.hash);
    addEventListener("hashchange", changed);
    return () => removeEventListener("hashchange", changed);
  }, []);
  const projects = useProjects() ?? [];
  const { project } = useHomeDraft();
  const open = hash.startsWith("#thread/") ? decodeURIComponent(hash.slice("#thread/".length)) : null;
  const titled = ROWS.find((each) => each.id === open);
  const other = prPageOf(hash) !== null ? "Pull Requests" : notesPageOf(hash) !== null ? "Notes" : hash.startsWith("#settings") ? "Settings" : null;
  let main: ReactNode = <Where owner={HOME} title={`New chat${project ? ` in ${project}` : ""}`} />;
  if (titled) main = <Where owner={titled.id} title={titled.title} />;
  if (other) main = <div className="m-auto text-lg font-medium">{other}</div>;
  return (
    <div className="fixed inset-0">
      <SidebarProvider open onOpenChange={() => {}}>
        <AppSidebar
          rows={ROWS}
          projects={projects}
          active={open}
          offline={false}
          onOpen={(id) => (window.location.hash = `#thread/${encodeURIComponent(id)}`)}
          onNewSession={() => (window.location.hash = "")}
          onNewChat={() => (window.location.hash = "")}
        />
        <div className="main-surface flex min-w-0 flex-1 flex-col overflow-clip pt-tab-bar">{main}</div>
        {!other && <TabBar owner={open ?? HOME} row={titled} offline={false} />}
        <TitlebarNav hash={hash} rows={ROWS} />
      </SidebarProvider>
    </div>
  );
}

if (!window.location.hash) window.location.hash = "#thread/s1";
fakeDaemon();
createRoot(document.getElementById("root")!).render(<Page />);
