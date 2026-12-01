// The real Notes page (the app's sidebar, its Notes nav and page) outside Electron, on a fake daemon that keeps the
// mockup's notes in memory and answers `subscribe` and `note …`. Not the app.
import "../../src/settings/pages";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import "./mockup.css";
import { SidebarProvider } from "../../src/components/sidebar";
import { NotesNav } from "../../src/notes/nav";
import { NotesPage } from "../../src/notes/page";
import { notesPageOf } from "../../src/notes/route";
import { useProjects } from "../../src/projects/projects";
import { AppSidebar } from "../../src/sidebar/sidebar";
import { NOTES, PROJECTS } from "./fake";

// `?empty`: no notes yet, the page as a new user first sees it.
const EMPTY = new URLSearchParams(window.location.search).has("empty");
const notes = EMPTY ? [] : NOTES.map((each) => ({ ...each, revision: "1" }));

function fakeDaemon() {
  const { port1, port2 } = new MessageChannel();
  const say = (frame: object) => {
    const json = new TextEncoder().encode(JSON.stringify(frame));
    const out = new Uint8Array(4 + json.length);
    new DataView(out.buffer).setUint32(0, json.length);
    out.set(json, 4);
    port2.postMessage(out);
  };
  const flag = (args: string[], name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const note = (args: string[]): object | null => {
    const [verb, id, a, b] = args;
    const project = flag(args, "--project");
    const found = notes.find((each) => each.id === id);
    if (verb === "list") {
      const q = flag(args, "--q")?.toLowerCase() ?? "";
      const listed = notes.filter((each) => each.project === project && `${each.title} ${each.body}`.toLowerCase().includes(q));
      return { notes: listed.toSorted((x, y) => Number(y.pinned) - Number(x.pinned) || y.at - x.at).map(({ body: _, project: __, revision: ___, ...row }) => row) };
    }
    if (verb === "read") return found ? { head: found.head, title: found.title, body: found.body, revision: found.revision, chat: null } : { head: "", title: "", body: "", revision: "0", chat: null };
    if (verb === "write") {
      const title = a!.replace(/^\S+\s/, (lead) => (/\p{Extended_Pictographic}/u.test(lead) ? "" : lead)) || (b ?? "").split("\n")[0]!.replace(/^#+\s*/, "");
      const row = found ?? { id: id!, project: project!, head: "", title: "", name: "", preview: "", at: 0, pinned: false, match: null, body: "", revision: "0" };
      Object.assign(row, { head: a!, title, name: title, body: b!, preview: (b ?? "").split("\n").find((line) => line.trim() && !line.startsWith("#")) ?? "", at: Date.now(), revision: String(Number(row.revision) + 1) });
      if (!found) notes.push(row);
      return { revision: row.revision, title: row.title };
    }
    if (verb === "pin" && found) return (found.pinned = a === "on"), {};
    if (verb === "delete" && found) return notes.splice(notes.indexOf(found), 1), {};
    return null;
  };
  port2.onmessage = ({ data }: MessageEvent<Uint8Array>) => {
    const { id, op, args = [] } = JSON.parse(new TextDecoder().decode(data.subarray(4)));
    if (op === "subscribe") return say({ re: id, ok: true, n: 0, rows: [], projects: PROJECTS.map((each, at) => ({ ...each, folder: `/code/${each.id}`, trusted: true, setup: "", include: [], added: at })) });
    const reply = op === "run" && args[0] === "note" ? note(args.slice(2)) : null;
    say(reply ? { re: id, ok: true, ...reply } : { re: id, ok: false, error: "Not in this mockup" });
  };
  window.postMessage("daemon-port", "*", [port1]);
  say({ status: "running", pid: 1, version: "mockup", build: 0 });

}

function Page() {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const changed = () => setHash(window.location.hash);
    addEventListener("hashchange", changed);
    return () => removeEventListener("hashchange", changed);
  }, []);
  const open = notesPageOf(hash);
  const projects = useProjects() ?? [];
  return (
    <div className="fixed inset-0">
      <SidebarProvider open onOpenChange={() => {}}>
        <AppSidebar rows={[]} projects={projects} active={null} offline={false} onOpen={() => {}} onNewSession={() => {}} onNewChat={() => {}} nav={open !== null ? <NotesNav open={open || null} /> : undefined} />
        <div className="main-surface flex min-w-0 flex-1 flex-col overflow-clip pt-tab-bar">{open !== null && <NotesPage open={open || null} />}</div>
      </SidebarProvider>
    </div>
  );
}

if (!window.location.hash) window.location.hash = EMPTY ? "#notes" : `#notes/${NOTES[0]!.project}/${NOTES[0]!.id}`;
void fakeDaemon();
createRoot(document.getElementById("root")!).render(<Page />);
