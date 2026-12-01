// Mockup only: fake projects and notes, the app's frame with its sidebar, and a note open in the main area.
import type { LexicalEditor } from "lexical";
import { type ReactNode, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import "./mockup.css";
import "../../src/note/page.css";
import { Button } from "../../src/components/button";
import { EmptyState } from "../../src/components/empty-state";
import { NavHeader, NavList, NavRow, NavSection } from "../../src/components/nav";
import { SidebarPanel, SidebarProvider } from "../../src/components/sidebar";
import { ArrowLeft, ComposeEditSquare, MagnifyingGlassSearch, Plugin, Plus, PullRequestOpen, XCircleFilled } from "../../src/icons";
import { StickyNote } from "../../src/icons/tab";
import { NoteEditor } from "../../src/note/editor";
import { NoteOfEditor } from "../../src/note/image";
import { EmojiButton, NoteTopBar } from "../../src/note/top-bar";
import { ProjectBadge } from "../../src/sidebar/row";
import { type Listed, splitHead, UNTITLED_NOTE } from "../../../shared/notes";

export type Project = { id: string; name: string };
export type Note = Listed & { project: string; body: string };

export const PROJECTS: Project[] = [
  { id: "brigadier", name: "brigadier" },
  { id: "website", name: "website" },
  { id: "mobile", name: "mobile" },
];

const H = 3_600_000;
const now = Date.now();
let n = 0;
const note = (project: string, head: string, preview: string, hoursAgo: number, pinned = false): Note => {
  const { title } = splitHead(head);
  return { id: `n${n++}`, project, head, title, name: title, preview, at: now - hoursAgo * H, pinned, match: null, body: `${preview}\n\n- One thing to look at\n- Another, after it\n` };
};

export const NOTES: Note[] = [
  note("brigadier", "🚀 Release checklist", "Bump the build, run the drill, sign", 2, true),
  note("brigadier", "Relay timeouts", "Seen on slow Wi-Fi after 30s idle", 5),
  note("brigadier", "🧩 Sidebar ideas", "Notes like Pull Requests, a row that opens", 26),
  note("brigadier", "Onboarding sound", "Shorter, and softer at the end", 80),
  note("website", "💡 Landing copy", "Say what it does in one line", 1, true),
  note("website", "Pricing table", "Three columns, the middle one lit", 50),
  note("mobile", "Push notifications", "Ask after the first chat, not at launch", 8),
  note("mobile", "🐛 Sync crash on iOS 19", "Only when the phone wakes from sleep", 30),
  note("mobile", "Icon set", "Line icons at 1.5 stroke", 200),
];

export const projectOf = (id: string) => PROJECTS.find((each) => each.id === id)!;
export const byNewest = (a: Note, b: Note) => Number(b.pinned) - Number(a.pinned) || b.at - a.at;
export const titleOf = (each: Note) => each.title || UNTITLED_NOTE;
export const matches = (each: Note, query: string) => !query.trim() || `${each.title} ${each.preview}`.toLowerCase().includes(query.trim().toLowerCase());

/** The notes, a new one made in `project` and opened at once, as a variant keeps them. */
export function useNotes() {
  const [notes, setNotes] = useState(NOTES);
  const [open, setOpen] = useState<string | null>(NOTES[0]!.id);
  const add = (project: string) => {
    const made: Note = { id: `n${n++}`, project, head: "", title: "", name: "", preview: "", at: Date.now(), pinned: false, match: null, body: "" };
    setNotes([made, ...notes]);
    setOpen(made.id);
  };
  return { notes, open: notes.find((each) => each.id === open) ?? null, setOpen, add };
}

/** A fake `note …` run for the real parts: `list` gives `project`'s notes (all with null), the rest just succeed. */
export const fakeRun = (notes: Note[], project: string | null) => async (args: string[]) => {
  if (args[0] !== "list") return { ok: true };
  const query = args[2] ?? "";
  return { ok: true, notes: notes.filter((each) => (project === null || each.project === project) && matches(each, query)).toSorted(byNewest) };
};

/** A note's row in the sidebar: its emoji or a note glyph, its title, and at its end what's given (its project's badge). */
export function NoteRow({ note, current, end, onOpen }: { note: Note; current: boolean; end?: ReactNode; onOpen: () => void }) {
  const { emoji } = splitHead(note.head);
  return (
    <li>
      <NavRow aria-current={current ? "page" : undefined} onClick={onOpen}>
        {emoji ? (
          <span aria-hidden className="w-icon-md shrink-0 text-center leading-none">
            {emoji}
          </span>
        ) : (
          <StickyNote aria-hidden className="text-quiet-foreground" />
        )}
        <span className="min-w-0 flex-1 truncate">{titleOf(note)}</span>
        {end}
      </NavRow>
    </li>
  );
}

export const Badge = ({ project }: { project: string }) => <ProjectBadge id={project} name={projectOf(project).name} />;

/** The Pull Requests page's search box, as its sidebar draws it. */
export function SearchBox({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <div className="ps-2 pe-2.5 pb-2">
      <label className="flex h-nav-search min-w-0 items-center gap-2 rounded-capsule border border-fill-active bg-fill px-3 has-focus-visible:focus-ring">
        <MagnifyingGlassSearch aria-hidden className="size-icon-md shrink-0 text-quiet-foreground" />
        <input aria-label="Search notes" placeholder="Search notes" value={value} onChange={(event) => onChange(event.target.value)} className="min-w-0 flex-1 cursor-text bg-transparent text-sm outline-none placeholder:text-faint-foreground" />
        {value && (
          <button type="button" aria-label="Clear search" className="flex shrink-0 cursor-pointer items-center text-faint-foreground hover:text-foreground" onClick={() => onChange("")}>
            <XCircleFilled className="size-icon-sm" />
          </button>
        )}
      </label>
    </div>
  );
}

export const LIST = "scroll-edge-fade edge-fade-sidebar scroll-gutter flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto ps-2 pt-1 pb-2";

/** The app's own sidebar, cut down: its rows with Notes under Pull Requests, which opens the Notes page. */
function AppNav({ onNotes }: { onNotes: () => void }) {
  return (
    <>
      <NavHeader title="Brigadier" />
      <div className={LIST}>
        <NavList>
          <li>
            <NavRow>
              <ComposeEditSquare />
              New chat
            </NavRow>
          </li>
          <li>
            <NavRow>
              <Plugin />
              Plugins
            </NavRow>
          </li>
          <li>
            <NavRow>
              <PullRequestOpen />
              Pull Requests
            </NavRow>
          </li>
          <li>
            <NavRow onClick={onNotes}>
              <StickyNote />
              Notes
            </NavRow>
          </li>
        </NavList>
        <NavSection title="Projects">
          <NavList>
            {PROJECTS.map((each) => (
              <li key={each.id}>
                <NavRow>
                  <Badge project={each.id} />
                  {each.name}
                </NavRow>
              </li>
            ))}
          </NavList>
        </NavSection>
      </div>
    </>
  );
}

/** The app's frame: the sidebar showing `nav` (the Notes page's) until Back to app, and the main area. */
function Frame({ nav, children }: { nav: ReactNode; children: ReactNode }) {
  const [inNotes, setInNotes] = useState(true);
  return (
    <div className="fixed inset-0">
      <SidebarProvider open onOpenChange={() => {}}>
        <SidebarPanel>
          {inNotes ? (
            <>
              {nav}
              <div className="shrink-0 ps-2 pe-2.5 pt-1 pb-2">
                <NavRow onClick={() => setInNotes(false)}>
                  <ArrowLeft className="text-quiet-foreground" />
                  <span className="truncate">Back to app</span>
                </NavRow>
              </div>
            </>
          ) : (
            <AppNav onNotes={() => setInNotes(true)} />
          )}
        </SidebarPanel>
        <div className="main-surface flex min-w-0 flex-1 flex-col overflow-clip pt-tab-bar">{inNotes ? children : <EmptyState variant="centered" title="The app's page" className="m-auto" />}</div>
      </SidebarProvider>
    </div>
  );
}

/** A note in the main area, no tab: its File and Insert bar, emoji and text, the real editor's. */
export function NotePane({ note, notes }: { note: Note; notes: Note[] }) {
  const editor = useRef<LexicalEditor | null>(null);
  const { emoji, title } = splitHead(note.head);
  const [chosen, setChosen] = useState(emoji);
  const body = note.title ? `# ${title}\n\n${note.body}` : note.body;
  return (
    <div className="note-tab">
      <NoteTopBar content={{ emoji: chosen, title, body }} name={titleOf(note)} listing={false} editor={() => editor.current} onList={() => {}} onRename={() => {}} onDelete={async () => null} />
      <div className="note-scroll">
        <div className="note-column">
          <div className="note-heading">
            <EmojiButton emoji={chosen} onChange={setChosen} />
          </div>
          <NoteOfEditor.Provider value={{ note: note.id, run: fakeRun(notes, null) as never }}>
            <NoteEditor key={note.id} active body={body} label={titleOf(note)} editorRef={editor} onChange={() => {}} />
          </NoteOfEditor.Provider>
        </div>
      </div>
    </div>
  );
}

/** The main area with no note open. */
export function NoNote({ onNew }: { onNew?: () => void }) {
  return (
    <div className="m-auto flex flex-col items-center gap-3">
      <EmptyState variant="centered" icon={StickyNote} title="No note open" detail="Pick one in the sidebar, or start a new one." />
      {onNew && (
        <Button size="sm" onClick={onNew}>
          <Plus aria-hidden />
          New note
        </Button>
      )}
    </div>
  );
}

/** Draws a variant: its Notes nav in the sidebar, the main area beside it. */
export function show(Variant: () => { nav: ReactNode; main: ReactNode }) {
  function Page() {
    const { nav, main } = Variant();
    return <Frame nav={nav}>{main}</Frame>;
  }
  createRoot(document.getElementById("root")!).render(<Page />);
}
