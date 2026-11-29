import { NotesProject } from "../note/run";
import { NoteTab } from "../shell/note-tab";
import { HOME } from "../shell/tab-store";
import { NoNote } from "./nav";
import { type OpenNote, openNote } from "./route";

/** The Notes page's main area: the open note as its tab draws it, on its project's notes, or none open. */
export function NotesPage({ open }: { open: OpenNote | null }) {
  return (
    <main className="flex min-h-0 flex-1 flex-col">
      {/* The titlebar's row stays empty and drags the window, as on the Pull Requests page. */}
      <div className="app-drag -mt-tab-bar h-tab-bar shrink-0" />
      {open ? (
        <NotesProject.Provider value={open.project}>
          <NoteTab key={`${open.project}/${open.note}`} owner={HOME} note={open.note} tabId="" active page={{ open: (note) => openNote({ project: open.project, note }), gone: () => openNote() }} />
        </NotesProject.Provider>
      ) : (
        <NoNote />
      )}
    </main>
  );
}
