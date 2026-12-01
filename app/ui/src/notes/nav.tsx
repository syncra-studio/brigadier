import { cloneElement, type ReactElement, type ReactNode, useCallback, useEffect, useState, useSyncExternalStore } from "react";

import { Button } from "../components/button";
import { EmptyState } from "../components/empty-state";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "../components/menu";
import { NavHeader, NavList, NavRow, NavSection } from "../components/nav";
import { Select } from "../components/select";
import { Skeleton } from "../components/skeleton";
import { Folder, MagnifyingGlassSearch, Plus, XCircleFilled } from "../icons";
import { StickyNote } from "../icons/tab";
import { useDaemon } from "../daemon";
import { useNoteChanges } from "../note/run";
import { useProjects, type Shown } from "../projects/projects";
import { daemonRun, failure } from "../session/composer";
import { newId } from "../session/store";
import { BackToApp } from "../settings/shell";
import { HOME } from "../shell/tab-store";
import { ProjectBadge } from "../sidebar/row";
import { useStored } from "../sidebar/sidebar";
import { Starters } from "./starters";
import { type Listed, NOTE_WORDS, splitHead, UNTITLED_NOTE } from "../../../shared/notes";
import { type OpenNote, openNote } from "./route";

/*
 * The Notes page's sidebar, as Pull Requests' (mockup A): Notes and New note, a project picker over one list, the
 * search, then Pinned and Recents. With All projects each row wears its project's badge and New note asks which
 * project; the pick is kept. A note opens in the main area, no tab first.
 */

const ALL = "all";
/** Waits this long after typing before the search is asked, as the notes column does. */
const SEARCH_AFTER_MS = 120;

export type NoteRow = Listed & { project: string };

/** A note's row: its emoji or a note glyph, its title, and at its end what's given (its project's badge). */
export function NoteNavRow({ note, current, end, onOpen }: { note: NoteRow; current: boolean; end?: ReactNode; onOpen: () => void }) {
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
        <span className="min-w-0 flex-1 truncate">{note.title || UNTITLED_NOTE}</span>
        {end}
      </NavRow>
    </li>
  );
}

/** The Pull Requests page's search box, as its sidebar draws it. */
export function NotesSearch({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <div className="ps-2 pe-2.5 pb-2">
      <label className="flex h-nav-search min-w-0 items-center gap-2 rounded-capsule border border-fill-active bg-fill px-3 has-focus-visible:focus-ring">
        <MagnifyingGlassSearch aria-hidden className="size-icon-md shrink-0 text-quiet-foreground" />
        <input
          aria-label={NOTE_WORDS.search}
          placeholder={NOTE_WORDS.search}
          value={value}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => event.key === "Escape" && value && (event.stopPropagation(), onChange(""))}
          className="min-w-0 flex-1 cursor-text bg-transparent text-sm outline-none placeholder:text-faint-foreground"
        />
        {value && (
          <button type="button" aria-label="Clear search" className="flex shrink-0 cursor-pointer items-center rounded-capsule text-faint-foreground hover:text-foreground focus-visible:focus-ring" onClick={() => onChange("")}>
            <XCircleFilled className="size-icon-sm" />
          </button>
        )}
      </label>
    </div>
  );
}

/** The main area with no note open: the starters while the picked projects have no notes yet. */
export function NoNote() {
  const { projects, project, ids } = useNotesProjects();
  const { rows, error } = useNotes(ids, "");
  if (rows?.length === 0 && !error && projects?.length) return <Starters project={project} projects={projects} />;
  return <EmptyState variant="centered" icon={StickyNote} title="No note open" detail="Pick one in the sidebar, or start a new one." className="m-auto" />;
}

const PICK = "notes.project";
const picked = new Set<() => void>();
const subscribe = (on: () => void) => (picked.add(on), () => void picked.delete(on));
const pickOf = () => localStorage.getItem(PICK);

/** The projects the Notes page shows, the kept pick (all when it's gone, the project removed), and their ids; the
 *  pick shared by the sidebar and the main area. */
export function useNotesProjects() {
  const projects = useProjects()?.filter((each) => !each.pending);
  const saved = useSyncExternalStore(subscribe, pickOf);
  const pick = saved === null ? ALL : (JSON.parse(saved) as string);
  const project = projects?.some((each) => each.id === pick) ? pick : ALL;
  const setPicked = (next: string) => (localStorage.setItem(PICK, JSON.stringify(next)), picked.forEach((on) => on()));
  return { projects, project, setPicked, ids: projects ? (project === ALL ? projects.map((each) => each.id) : [project]) : [] };
}

/** A New note button `render`s: in one project it makes the note there, with All projects it asks which. */
export function NewNote({ project, projects, make, render, children }: { project: string; projects: Shown[] | undefined; make: (project: string) => void; render: ReactElement<{ onClick?: () => void; disabled?: boolean; children?: ReactNode }>; children: ReactNode }) {
  if (project !== ALL) return cloneElement(render, { onClick: () => make(project), children });
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger disabled={!projects?.length} render={render}>
        {children}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuLabel variant="heading">New note in</DropdownMenuLabel>
        {(projects ?? []).map((each) => (
          <DropdownMenuItem key={each.id} onClick={() => make(each.id)}>
            <ProjectBadge id={each.id} name={each.name} icon={each.icon} />
            {each.name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const byNewest = (a: NoteRow, b: NoteRow) => Number(b.pinned) - Number(a.pinned) || b.at - a.at;

/** `projects`' notes, Rust's `note list` of each, matching `query`; again on any note's change. */
export function useNotes(projects: string[], query: string): { rows: NoteRow[] | null; error: string | null } {
  const [read, setRead] = useState<{ key: string; rows: NoteRow[] | null; error: string | null }>({ key: "", rows: null, error: null });
  const [version, setVersion] = useState(0);
  useNoteChanges(useCallback(() => setVersion((n) => n + 1), []));
  const key = projects.join("\n");
  // Read again once Rust is back: a read while it was away only says so.
  const { daemon } = useDaemon();
  useEffect(() => {
    let live = true;
    const words = query.trim();
    const timer = window.setTimeout(
      () =>
        void Promise.all(projects.map((project) => daemonRun(["note", HOME, "list", "--project", project, ...(words ? ["--q", words] : [])]).then((reply) => ({ project, reply })))).then((replies) => {
          if (!live) return;
          const failed = replies.find((each) => !each.reply.ok);
          const rows = replies.flatMap(({ project, reply }) => (reply.ok ? (reply.notes as Listed[]).map((note) => ({ ...note, project })) : []));
          setRead({ key, rows: rows.toSorted(byNewest), error: failed ? failure(failed.reply) : null });
        }),
      words ? SEARCH_AFTER_MS : 0,
    );
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [key, query, version, daemon]); // eslint-disable-line react-hooks/exhaustive-deps
  // Another project's list reads as loading, never as these projects' (a search keeps its last while it's asked).
  return read.key === key ? read : { rows: null, error: null };
}

export function NotesNav({ open }: { open: OpenNote | null }) {
  const { projects, project, setPicked, ids } = useNotesProjects();
  const [query, setQuery] = useState("");
  const [folded, setFolded] = useStored<string[]>("notes.folded", []);
  const { rows, error } = useNotes(ids, query);
  const named = new Map((projects ?? []).map((each) => [each.id, each]));
  const badge = (id: string) => {
    const each = named.get(id);
    return each && <ProjectBadge id={each.id} name={each.name} icon={each.icon} />;
  };
  const make = (id: string) => openNote({ project: id, note: newId() });
  const section = (id: string, title: string, list: NoteRow[]) =>
    list.length > 0 && (
      <NavSection title={title} open={!folded.includes(id)} onOpenChange={(on) => setFolded(on ? folded.filter((each) => each !== id) : [...folded, id])}>
        <NavList>
          {list.map((each) => (
            <NoteNavRow
              key={`${each.project}/${each.id}`}
              note={each}
              current={each.id === open?.note && each.project === open.project}
              end={project === ALL && badge(each.project)}
              onOpen={() => openNote({ project: each.project, note: each.id })}
            />
          ))}
        </NavList>
      </NavSection>
    );
  const newNote = (
    <NewNote project={project} projects={projects} make={make} render={<TooltipIconButton look="head" tooltip={NOTE_WORDS.new} />}>
      <Plus />
    </NewNote>
  );
  return (
    <>
      <div className="shrink-0">
        <NavHeader title="Notes" actions={newNote} />
      </div>
      <div className="ps-2 pe-2.5 pb-2">
        <Select
          label="Project"
          value={project}
          align="start"
          className="w-full"
          icon={project === ALL ? <Folder /> : badge(project)}
          options={[{ value: ALL, label: "All projects" }, ...(projects ?? []).map((each) => ({ value: each.id, label: each.name }))]}
          onChange={setPicked}
        />
      </div>
      <NotesSearch value={query} onChange={setQuery} />
      <div className="scroll-edge-fade edge-fade-sidebar scroll-gutter flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto ps-2 pt-1 pb-2">
        {rows === null ? (
          <div aria-label="Loading notes" className="flex flex-col gap-2 px-2 py-1">
            <Skeleton className="h-4 w-4/5" />
            <Skeleton className="h-4 w-3/5" />
          </div>
        ) : (
          <>
            {section("pinned", "Pinned", rows.filter((each) => each.pinned))}
            {section("recents", "Recents", rows.filter((each) => !each.pinned))}
            {rows.length === 0 && !error && !query && projects?.length ? (
              <div className="flex flex-col items-start gap-1 px-2 py-1">
                <p className="text-sm text-quiet-foreground">{NOTE_WORDS.none}</p>
                <NewNote project={project} projects={projects} make={make} render={<Button variant="link-blue" size="inline" />}>
                  <Plus aria-hidden />
                  {NOTE_WORDS.new}
                </NewNote>
              </div>
            ) : (
              (error || rows.length === 0) && (
              <p className={error ? "px-2 py-1 text-sm text-destructive" : "px-2 py-1 text-sm text-faint-foreground"}>{error ?? (projects?.length === 0 ? "Add a project to keep notes." : query ? NOTE_WORDS.noMatch : NOTE_WORDS.none)}</p>
              )
            )}
          </>
        )}
      </div>
      <BackToApp />
    </>
  );
}
