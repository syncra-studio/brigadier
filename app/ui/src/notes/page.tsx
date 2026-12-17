import { type ReactNode, useMemo } from "react";

import { NotesProject } from "../note/run";
import { useStartModel } from "../note/chat";
import { NoteTab } from "../shell/note-tab";
import { HOME } from "../shell/tab-store";
import { cx } from "../components/cx";
import { NoNote, NotesList } from "./nav";
import { deletedNotes, holdLeave, type OpenNote, openNote, ownNote } from "./route";

/** The open note's project and what its chat starts on: alone redrawn as the rows change, the note given as it was. */
function NotesModel({ project, children }: { project: string; children: ReactNode }) {
  const { model, loading } = useStartModel(project);
  const value = useMemo(
    () => ({ project, model, modelsLoading: loading }),
    // The model is made anew on each read of the rows: kept while it's the same.
    [project, model?.provider, model?.model, model?.effort, model?.fast, loading], // eslint-disable-line react-hooks/exhaustive-deps
  );
  return <NotesProject.Provider value={value}>{children}</NotesProject.Provider>;
}

/** The Notes page: its list card, then the open note as its tab draws it, on its project's notes, or none open.
 *  `active`: in sight, so its side chat is followed and a new note goes to its project. */
export function NotesPage({ open: asked, active = true }: { open: OpenNote | null; active?: boolean }) {
  const open = asked && !deletedNotes.has(asked.note) ? asked : null;
  return (
    <>
      <NotesList open={open} active={active} />
      <main className={cx("page-card flex-1", !open && "@max-card-one-row:hidden")}>
        {open ? (
          <NotesModel project={open.project}>
            <NoteTab
              // Moved to another project, it stays as it is, its cursor and Undo kept.
              key={open.note}
              owner={HOME}
              note={open.note}
              tabId=""
              active={active}
              page={{ open: (note, project = open.project) => openNote({ project, note }), gone: () => openNote(), hold: holdLeave, own: ownNote }}
            />
          </NotesModel>
        ) : (
          <NoNote />
        )}
      </main>
    </>
  );
}
