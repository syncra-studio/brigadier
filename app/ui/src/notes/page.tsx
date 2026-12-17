import { NotesProject } from "../note/run";
import { useStartModel } from "../note/chat";
import { NoteTab } from "../shell/note-tab";
import { HOME } from "../shell/tab-store";
import { cx } from "../components/cx";
import { NoNote, NotesList } from "./nav";
import { deletedNotes, holdLeave, type OpenNote, openNote, ownNote } from "./route";

/** The Notes page: its list card, then the open note as its tab draws it, on its project's notes, or none open. */
export function NotesPage({ open: asked }: { open: OpenNote | null }) {
  const open = asked && !deletedNotes.has(asked.note) ? asked : null;
  const { model, loading } = useStartModel(open?.project);
  return (
    <>
      <NotesList open={open} />
      <main className={cx("page-card flex-1", !open && "@max-card-one-row:hidden")}>
        {open ? (
          <NotesProject.Provider value={{ project: open.project, model, modelsLoading: loading }}>
            <NoteTab
              // Moved to another project, it stays as it is, its cursor and Undo kept.
              key={open.note}
              owner={HOME}
              note={open.note}
              tabId=""
              active
              page={{ open: (note, project = open.project) => openNote({ project, note }), gone: () => openNote(), hold: holdLeave, own: ownNote }}
            />
          </NotesProject.Provider>
        ) : (
          <NoNote />
        )}
      </main>
    </>
  );
}
