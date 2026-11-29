// Mockup C, "Three columns": as Apple Notes, the sidebar lists All notes and each project with its count; the main
// area is the note tab's own notes column for the pick, then the note. New note goes in the picked project.
import { useMemo, useState } from "react";

import { NavHeader, NavList, NavRow, NavSection } from "../../src/components/nav";
import { StickyNote } from "../../src/icons/tab";
import { NotesColumn } from "../../src/note/list";
import { Badge, fakeRun, LIST, NoNote, NotePane, PROJECTS, show, useNotes } from "./fake";

function C() {
  const { notes, open, setOpen, add } = useNotes();
  const [project, setProject] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const run = useMemo(() => fakeRun(notes, project), [notes, project]);
  const row = (id: string | null, label: string, icon: React.ReactNode) => (
    <li key={id ?? "all"}>
      <NavRow aria-current={project === id ? "page" : undefined} onClick={() => setProject(id)}>
        {icon}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="text-xs text-faint-foreground">{notes.filter((each) => id === null || each.project === id).length}</span>
      </NavRow>
    </li>
  );
  const nav = (
    <>
      <NavHeader title="Notes" />
      <div className={LIST}>
        <NavList>{row(null, "All notes", <StickyNote />)}</NavList>
        <NavSection title="Projects">
          <NavList>{PROJECTS.map((each) => row(each.id, each.name, <Badge project={each.id} />))}</NavList>
        </NavSection>
      </div>
    </>
  );
  const main = (
    <div className="flex min-h-0 flex-1">
      <NotesColumn
        note={open?.id ?? ""}
        run={run as never}
        renaming={renaming}
        onRenaming={setRenaming}
        onOpen={setOpen}
        // shortcut: All notes makes it in the first project; the real one would ask which.
        onNew={() => add(project ?? PROJECTS[0]!.id)}
        onRenameOpen={() => {}}
        onDeleteOpen={() => {}}
      />
      {open ? <NotePane note={open} notes={notes} /> : <NoNote />}
    </div>
  );
  return { nav, main };
}

show(C);
