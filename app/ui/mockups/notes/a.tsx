// Mockup A, "Project picker": the Notes page's sidebar as Pull Requests', a project picker over one list, Pinned then
// Recents; with All projects each row wears its project's badge, and New note asks which project.
import { useState } from "react";

import { TooltipIconButton } from "../../src/components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "../../src/components/menu";
import { NavHeader, NavList, NavSection } from "../../src/components/nav";
import { Select } from "../../src/components/select";
import { Folder, Plus } from "../../src/icons";
import { Badge, byNewest, LIST, matches, NoNote, NotePane, NoteRow, PROJECTS, SearchBox, show, useNotes } from "./fake";

const ALL = "all";

function A() {
  const { notes, open, setOpen, add } = useNotes();
  const [project, setProject] = useState(ALL);
  const [query, setQuery] = useState("");
  const [folded, setFolded] = useState<string[]>([]);
  const shown = notes.filter((each) => (project === ALL || each.project === project) && matches(each, query)).toSorted(byNewest);
  const section = (id: string, title: string, rows: typeof shown) =>
    rows.length > 0 && (
      <NavSection title={title} open={!folded.includes(id)} onOpenChange={(on) => setFolded(on ? folded.filter((each) => each !== id) : [...folded, id])}>
        <NavList>
          {rows.map((each) => (
            <NoteRow key={each.id} note={each} current={each.id === open?.id} end={project === ALL && <Badge project={each.project} />} onOpen={() => setOpen(each.id)} />
          ))}
        </NavList>
      </NavSection>
    );
  const newNote =
    project === ALL ? (
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger render={<TooltipIconButton look="head" tooltip="New note" />}>
          <Plus />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          <DropdownMenuLabel variant="heading">New note in</DropdownMenuLabel>
          {PROJECTS.map((each) => (
            <DropdownMenuItem key={each.id} onClick={() => add(each.id)}>
              <Badge project={each.id} />
              {each.name}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    ) : (
      <TooltipIconButton look="head" tooltip="New note" onClick={() => add(project)}>
        <Plus />
      </TooltipIconButton>
    );
  const nav = (
    <>
      <NavHeader title="Notes" actions={newNote} />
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
        {section("pinned", "Pinned", shown.filter((each) => each.pinned))}
        {section("recents", "Recents", shown.filter((each) => !each.pinned))}
        {shown.length === 0 && <p className="px-2 py-1 text-sm text-faint-foreground">{query ? "No notes match." : "No notes yet."}</p>}
      </div>
    </>
  );
  return { nav, main: open ? <NotePane note={open} notes={notes} /> : <NoNote /> };
}

show(A);
