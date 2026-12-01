// Mockup only: the Notes page with no notes yet, as each variant draws it. A note made here opens in the real editor
// and lists in Recents, so a variant can be tried to its first note.
import { cloneElement, type ReactElement, type ReactNode, useState } from "react";

import "./mockup.css";
import { TooltipIconButton } from "../../src/components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "../../src/components/menu";
import { NavHeader, NavList, NavSection } from "../../src/components/nav";
import { Select } from "../../src/components/select";
import { Folder, Plus } from "../../src/icons";
import { splitHead } from "../../../shared/notes";
import { Badge, LIST, type Note, NotePane, NoteRow, PROJECTS, SearchBox, show } from "../notes/fake";

export const ALL = "all";
let n = 0;

export type Empty = {
  /** The project picked in the sidebar, or ALL. */
  project: string;
  /** Makes a note in `project` (the picked one if it's one) with `head` and `body`, and opens it. */
  add: (project: string, head?: string, body?: string) => void;
};

/** The New note menu or button, as the real sidebar's: with All projects it asks which. */
export function NewNote({ project, add, render, children }: Empty & { render: ReactElement<{ onClick?: () => void; children?: ReactNode }>; children: ReactNode }) {
  if (project !== ALL) return cloneElement(render, { onClick: () => add(project), children });
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger render={render}>{children}</DropdownMenuTrigger>
      <DropdownMenuContent align="center" className="w-52">
        <DropdownMenuLabel variant="heading">New note in</DropdownMenuLabel>
        {PROJECTS.map((each) => (
          <DropdownMenuItem key={each.id} onClick={() => add(each.id)}>
            <Badge project={each.id} />
            {each.name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Draws a variant: the real sidebar's header, picker and search over `list` (shown while there are no notes), and `main`. */
export function showEmpty(variant: (empty: Empty) => { list: ReactNode; main: ReactNode }) {
  show(function Variant() {
    const [notes, setNotes] = useState<Note[]>([]);
    const [open, setOpen] = useState<string | null>(null);
    const [project, setProject] = useState(ALL);
    const [query, setQuery] = useState("");
    const add = (into: string, head = "", body = "") => {
      const { title } = splitHead(head);
      const made: Note = { id: `e${n++}`, project: into === ALL ? PROJECTS[0]!.id : into, head, title, name: title, preview: "", at: Date.now(), pinned: false, match: null, body };
      setNotes([made, ...notes]);
      setOpen(made.id);
    };
    const empty = { project, add };
    const shown = notes.filter((each) => project === ALL || each.project === project);
    const current = notes.find((each) => each.id === open);
    const drawn = variant(empty);
    const nav = (
      <>
        <NavHeader title="Notes" actions={
            <NewNote {...empty} render={<TooltipIconButton look="head" tooltip="New note" />}>
              <Plus />
            </NewNote>
          } />
        <div className="ps-2 pe-2.5 pb-2">
          <Select
            label="Project"
            value={project}
            align="start"
            className="w-full"
            icon={project === ALL ? <Folder /> : <Badge project={project} />}
            options={[{ value: ALL, label: "All projects" }, ...PROJECTS.map((each) => ({ value: each.id, label: each.name }))]}
            onChange={setProject}
          />
        </div>
        <SearchBox value={query} onChange={setQuery} />
        <div className={LIST}>
          {shown.length > 0 ? (
            <NavSection title="Recents">
              <NavList>
                {shown.map((each) => (
                  <NoteRow key={each.id} note={each} current={each.id === open} end={project === ALL && <Badge project={each.project} />} onOpen={() => setOpen(each.id)} />
                ))}
              </NavList>
            </NavSection>
          ) : (
            drawn.list
          )}
        </div>
      </>
    );
    return { nav, main: current ? <NotePane note={current} notes={notes} /> : drawn.main };
  });
}
