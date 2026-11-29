// Mockup B, "By project": the Notes page's sidebar groups the notes under each project, as the app's sidebar groups
// chats; each project folds and its + makes a note there at once. One search looks through them all.
import { useState } from "react";

import { NavHeader, NavList, NavSection } from "../../src/components/nav";
import { RowAction } from "../../src/components/row-action";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../src/components/tooltip";
import { Pin } from "../../src/icons/sidebar";
import { Plus } from "../../src/icons";
import { byNewest, LIST, matches, NoNote, NotePane, NoteRow, PROJECTS, SearchBox, show, useNotes } from "./fake";

function B() {
  const { notes, open, setOpen, add } = useNotes();
  const [query, setQuery] = useState("");
  const [folded, setFolded] = useState<string[]>([]);
  const shown = notes.filter((each) => matches(each, query));
  const nav = (
    <>
      <NavHeader title="Notes" />
      <SearchBox value={query} onChange={setQuery} />
      <div className={LIST}>
        {PROJECTS.map((project) => {
          const rows = shown.filter((each) => each.project === project.id).toSorted(byNewest);
          if (query && !rows.length) return null;
          return (
            <NavSection
              key={project.id}
              title={project.name}
              open={Boolean(query) || !folded.includes(project.id)}
              onOpenChange={(on) => setFolded(on ? folded.filter((each) => each !== project.id) : [...folded, project.id])}
              actions={
                <Tooltip>
                  <TooltipTrigger render={<RowAction header aria-label={`New note in ${project.name}`} onClick={() => add(project.id)} />}>
                    <Plus />
                  </TooltipTrigger>
                  <TooltipContent side="bottom">New note in {project.name}</TooltipContent>
                </Tooltip>
              }
            >
              <NavList>
                {rows.map((each) => (
                  <NoteRow key={each.id} note={each} current={each.id === open?.id} end={each.pinned && <Pin aria-label="Pinned" className="size-icon-sm text-quiet-foreground" />} onOpen={() => setOpen(each.id)} />
                ))}
                {!rows.length && <li className="px-2 py-1 text-sm text-faint-foreground">No notes yet.</li>}
              </NavList>
            </NavSection>
          );
        })}
        {query && !shown.length && <p className="px-2 py-1 text-sm text-faint-foreground">No notes match.</p>}
      </div>
    </>
  );
  return { nav, main: open ? <NotePane note={open} notes={notes} /> : <NoNote /> };
}

show(B);
