import { cloneElement, type ReactElement, type ReactNode, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { Button } from "../components/button";
import { ConfirmDialog } from "../components/confirm-dialog";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { TooltipIconButton } from "../components/icon-button";
import { Input } from "../components/input";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/menu";
import { NavList, NavRow, NavSection } from "../components/nav";
import { RowAction, RowActionsSlot } from "../components/row-action";
import { Select } from "../components/select";
import { Skeleton } from "../components/skeleton";
import { showToast } from "../components/toast";
import { DotsHorizontal, Folder, MagnifyingGlassSearch, Plus, XCircleFilled } from "../icons";
import { StickyNote } from "../icons/tab";
import { useDaemon } from "../daemon";
import { runNote, useNoteChanges } from "../note/run";
import { copyNote, DeletedLine, downloadNote, NoteFileItems } from "../note/top-bar";
import { useProjects, type Shown } from "../projects/projects";
import { daemonRun, failure } from "../session/composer";
import { newId } from "../session/store";
import { setNoteTitle } from "../shell/note-tab";
import { HOME } from "../shell/tab-store";
import { HIDE_ON_HOVER, ProjectBadge } from "../sidebar/row";
import { dropNotePin, findNotePin, toggleNotePin, usePins } from "../sidebar/pins";
import { useStored } from "../sidebar/sidebar";
import { Starters } from "./starters";
import { type Listed, NOTE_WORDS, splitHead, UNTITLED_NOTE } from "../../../shared/notes";
import { deletedNotes, type OpenNote, openNote, openOwn } from "./route";

/*
 * The Notes page's list, its own card beside the sidebar (rUiiI): Notes and New note, a project picker over one list
 * (including projectless notes `<data>/notes/`), the search, then Pinned and Recents. With All projects each row wears
 * its project's badge and New note asks which project; the pick is kept. A note opens in the card beside, no tab first.
 */

const ALL = "all";
/** Projectless notes (`<data>/notes/`), matching mobile. */
const NONE = "";
const NONE_LABEL = "Chats without a project";
/** Waits this long after typing before the search is asked, as the notes column does. */
const SEARCH_AFTER_MS = 120;

export type NoteRow = Listed & { project: string };

// Hovered or focused, a row's badge gives way to its ⋯ over its end, the title making room for it.
const ROOM_FOR_ONE = "group-hover/row:pe-8 group-has-focus-visible/row:pe-8 group-has-data-popup-open/row:pe-8";

/** A note's row: its emoji or a note glyph, its title, and at its end what's given (its project's badge). Its ⋯ and a
 *  right-click open its tab's File actions, with Pin; Rename takes the name where it is. */
export function NoteNavRow({ note, current, end, onOpen }: { note: NoteRow; current: boolean; end?: ReactNode; onOpen: () => void }) {
  const { emoji } = splitHead(note.head);
  const pins = usePins();
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const title = note.title || UNTITLED_NOTE;
  const run = (args: string[]) => runNote(HOME, note.project || null, args, NoteNavRow).then((reply) => (reply.ok || showToast(failure(reply), { tone: "error" }), reply));
  // The open note's own actions, on what it holds as edited; another's read whole, the list holding only its first lines.
  const whole = (then: (content: { emoji: string | null; title: string; body: string }) => void) => {
    const own = current ? openOwn() : null;
    if (own) then(own.content());
    else void run(["read", note.id]).then((reply) => reply.ok && then({ ...splitHead(reply.head), body: reply.body }));
  };
  const rename = (name: string) => {
    setRenaming(false);
    if (name.trim() === note.name) return;
    void run(["rename", note.id, name.trim()]).then((reply) => reply.ok && setNoteTitle(note.id, reply.title));
  };
  const remove = () => {
    const own = current ? openOwn() : null;
    if (own) void own.remove().then((error) => error && showToast(`Could not delete: ${error}`, { tone: "error" }));
    else {
      void run(["delete", note.id]).then((reply) => {
        if (!reply.ok) return;
        deletedNotes.add(note.id);
        dropNotePin(note.id);
        if (current) openNote();
      });
    }
  };
  const items = (
    <NoteFileItems
      pinned={note.pinned}
      sidebarPinned={Boolean(findNotePin(pins, note.project, note.id))}
      onRename={() => requestAnimationFrame(() => setRenaming(true))}
      onPin={() => void run(["pin", note.id, note.pinned ? "off" : "on"])}
      onSidebarPin={() => toggleNotePin(note.project, note.id, title, emoji)}
      onCopy={() => whole((content) => void copyNote(content).then((said) => showToast(said)))}
      onDownload={() => whole((content) => downloadNote(content, title))}
      onDelete={() => setDeleting(true)}
    />
  );
  if (renaming)
    return (
      <li>
        <Input
          aria-label="Note name"
          autoFocus
          defaultValue={note.name}
          className="h-nav-row"
          onFocus={(event) => event.currentTarget.select()}
          onBlur={(event) => rename(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") rename(event.currentTarget.value);
            if (event.key === "Escape") (event.preventDefault(), setRenaming(false));
          }}
        />
      </li>
    );
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<li className="group/row relative" />}>
        <NavRow aria-current={current ? "page" : undefined} className={ROOM_FOR_ONE} onClick={onOpen} onDoubleClick={() => setRenaming(true)}>
          {emoji ? (
            <span aria-hidden className="w-icon-md shrink-0 text-center leading-none">
              {emoji}
            </span>
          ) : (
            <StickyNote aria-hidden className="text-quiet-foreground" />
          )}
          <span className="min-w-0 flex-1 truncate">{title}</span>
          {end && <span className={cx("flex shrink-0", HIDE_ON_HOVER)}>{end}</span>}
        </NavRow>
        <RowActionsSlot>
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger render={<RowAction aria-label={`Actions for ${title}`} />}>
              <DotsHorizontal />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" finalFocus={false}>{items}</DropdownMenuContent>
          </DropdownMenu>
        </RowActionsSlot>
      </ContextMenuTrigger>
      <ContextMenuContent finalFocus={false}>{items}</ContextMenuContent>
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={NOTE_WORDS.deleteTitle}
        description={<DeletedLine name={title} />}
        confirm="Delete"
        destructive
        onConfirm={() => (setDeleting(false), remove())}
      />
    </ContextMenu>
  );
}

/** The Notes list's search box. */
export function NotesSearch({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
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
  );
}

/** The main area with no note open: the starters while the picked projects have no notes yet. */
export function NoNote() {
  const { projects, project, ids } = useNotesProjects();
  const { rows, error } = useNotes(ids, "");
  if (rows?.length === 0 && !error && projects !== undefined) return <Starters project={project} projects={projects} />;
  return <EmptyState variant="centered" icon={StickyNote} title="No note open" detail="Pick one in the list, or start a new one." className="m-auto" />;
}

const PICK = "notes.project";
const picked = new Set<() => void>();
const subscribe = (on: () => void) => (picked.add(on), () => void picked.delete(on));
const pickOf = () => localStorage.getItem(PICK);

function parseSavedPick(saved: string | null): string {
  if (saved === null) return ALL;
  try {
    const parsed: unknown = JSON.parse(saved);
    return typeof parsed === "string" ? parsed : ALL;
  } catch {
    return ALL;
  }
}

/** The projects the Notes page shows, the kept pick (all when it's gone, the project removed), and their ids (including projectless `""`). */
export function useNotesProjects() {
  const projects = useProjects()?.filter((each) => !each.pending);
  const saved = useSyncExternalStore(subscribe, pickOf);
  const pick = parseSavedPick(saved);
  const project = pick === NONE || projects?.some((each) => each.id === pick) ? pick : ALL;
  const setPicked = (next: string) => (localStorage.setItem(PICK, JSON.stringify(next)), picked.forEach((on) => on()));
  const ids = useMemo(
    () => (projects ? (project === ALL ? [...projects.map((each) => each.id), NONE] : [project]) : []),
    [projects, project],
  );
  return { projects, project, setPicked, ids };
}

/** A New note button `render`s: in one project it makes the note there, with All projects it asks which (including projectless). */
export function NewNote({ project, projects, make, render, children }: { project: string; projects: Shown[] | undefined; make: (project: string) => void; render: ReactElement<{ onClick?: () => void; disabled?: boolean; children?: ReactNode }>; children: ReactNode }) {
  if (project !== ALL) return cloneElement(render, { onClick: () => make(project), children });
  if (projects && projects.length === 0) return cloneElement(render, { onClick: () => make(NONE), children });
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger disabled={projects === undefined} render={render}>
        {children}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuLabel variant="heading">New note in</DropdownMenuLabel>
        {(projects ?? []).map((each) => (
          <DropdownMenuItem key={each.id} onClick={() => make(each.id)}>
            <ProjectBadge id={each.id} name={each.name} icon={each.icon} colour={each.colour} />
            {each.name}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => make(NONE)}>
          <ProjectBadge name={null} />
          {NONE_LABEL}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const byNewest = (a: NoteRow, b: NoteRow) => Number(b.pinned) - Number(a.pinned) || b.at - a.at;

// Shared per-project list cache so NotesNav and NoNote never double-fetch, and single-project edits only refresh that project.
type Bucket = { rows: NoteRow[]; error: string | null };
const buckets = new Map<string, Bucket>();
const inFlight = new Map<string, Promise<void>>();
const pendingRefetch = new Set<string>();
const storeListeners = new Set<() => void>();
let storeTick = 0;
let lastDaemon: unknown = undefined;

const subscribeBuckets = (listener: () => void) => (storeListeners.add(listener), () => void storeListeners.delete(listener));
const getStoreTick = () => storeTick;
function notifyBuckets(): void {
  storeTick += 1;
  for (const listener of storeListeners) listener();
}

function listArgs(project: string, words: string): string[] {
  return ["note", HOME, "list", ...(project ? ["--project", project] : []), ...(words ? ["--q", words] : [])];
}

function fetchProject(project: string, force = false): void {
  if (!force && (buckets.has(project) || inFlight.has(project))) return;
  if (inFlight.has(project)) {
    if (force) pendingRefetch.add(project);
    return;
  }
  const work = daemonRun(listArgs(project, ""))
    .then((reply) => {
      buckets.set(project, {
        rows: reply.ok ? (reply.notes as Listed[]).map((note) => ({ ...note, project })) : [],
        error: reply.ok ? null : failure(reply),
      });
      notifyBuckets();
    })
    .finally(() => {
      inFlight.delete(project);
      if (pendingRefetch.delete(project)) fetchProject(project, true);
    });
  inFlight.set(project, work);
}

/** `projects`' notes, Rust's `note list` of each, matching `query`; shared across sidebar & main area, with scoped refreshes. */
function useNotes(projects: string[], query: string): { rows: NoteRow[] | null; error: string | null } {
  const words = query.trim();
  const key = projects.join("\n");
  const { daemon } = useDaemon();
  const tick = useSyncExternalStore(subscribeBuckets, getStoreTick);
  const [search, setSearch] = useState<{ key: string; rows: NoteRow[] | null; error: string | null }>({ key: "", rows: null, error: null });
  const [searchVersion, setSearchVersion] = useState(0);

  // Scoped refresh: when a single project changes on Home, only refresh that bucket instead of all projects.
  useNoteChanges(
    useCallback(
      (_note: string, changedProject: string | null, owner: string) => {
        if (owner === HOME) {
          fetchProject(changedProject ?? NONE, true);
        } else {
          for (const p of projects) fetchProject(p, true);
        }
        if (words) setSearchVersion((n) => n + 1);
      },
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [key, words],
    ),
  );

  // Fetch missing buckets (deduplicated across NotesNav and NoNote), and refresh all on daemon reconnect.
  useEffect(() => {
    const reconnected = daemon !== lastDaemon;
    if (reconnected) {
      lastDaemon = daemon;
      buckets.clear();
      notifyBuckets();
    }
    if (!words) {
      for (const p of projects) fetchProject(p, reconnected);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, words, daemon]);

  // Debounced search query (never cached in the shared empty-query buckets).
  useEffect(() => {
    if (!words) return;
    let live = true;
    const timer = window.setTimeout(
      () =>
        void Promise.all(projects.map((project) => daemonRun(listArgs(project, words)).then((reply) => ({ project, reply })))).then((replies) => {
          if (!live) return;
          const failed = replies.find((each) => !each.reply.ok);
          const rows = replies.flatMap(({ project, reply }) => (reply.ok ? (reply.notes as Listed[]).map((note) => ({ ...note, project })) : []));
          setSearch({ key: `${key}\0${words}`, rows: rows.toSorted(byNewest), error: failed ? failure(failed.reply) : null });
        }),
      SEARCH_AFTER_MS,
    );
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, words, searchVersion, daemon]);

  return useMemo(() => {
    void tick;
    if (words) return search.key === `${key}\0${words}` ? search : { rows: null, error: null };
    if (projects.length === 0) return { rows: null, error: null };
    const entries = projects.map((p) => buckets.get(p));
    if (entries.some((entry) => entry === undefined)) return { rows: null, error: null };
    const error = entries.find((entry) => entry?.error)?.error ?? null;
    const rows = entries.flatMap((entry) => entry!.rows).toSorted(byNewest);
    return { rows, error };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, words, tick, search]);
}

/** The list card; it folds away while a note is open and the main area is too narrow for both (main.tsx's page-cards). */
export function NotesList({ open }: { open: OpenNote | null }) {
  const { projects, project, setPicked, ids } = useNotesProjects();
  const [query, setQuery] = useState("");
  const [folded, setFolded] = useStored<string[]>("notes.folded", []);
  const { rows, error } = useNotes(ids, query);
  const named = new Map((projects ?? []).map((each) => [each.id, each]));
  const badge = (id: string) => {
    if (id === NONE) return <ProjectBadge name={null} />;
    const each = named.get(id);
    return each && <ProjectBadge id={each.id} name={each.name} icon={each.icon} colour={each.colour} />;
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
    <NewNote project={project} projects={projects} make={make} render={<TooltipIconButton look="bar" className="rounded-capsule" tooltip={NOTE_WORDS.new} />}>
      <Plus />
    </NewNote>
  );
  return (
    <nav aria-label="Notes" className={cx("page-card w-68 shrink-0 gap-2.5 px-2 pt-2 pb-3", open ? "@max-card-one-row:hidden" : "@max-card-one-row:flex-1")}>
      <div className="flex h-9 shrink-0 items-center ps-2">
        <h1 className="min-w-0 flex-1 truncate text-nav-title font-semibold">Notes</h1>
        {newNote}
      </div>
      <Select
        label="Project"
        value={project}
        align="start"
        className="w-full"
        icon={project === ALL ? <Folder /> : badge(project)}
        options={[
          { value: ALL, label: NOTE_WORDS.all },
          ...(projects ?? []).map((each) => ({ value: each.id, label: each.name })),
          { value: NONE, label: NONE_LABEL },
        ]}
        onChange={setPicked}
      />
      <NotesSearch value={query} onChange={setQuery} />
      <div className="scroll-edge-fade edge-fade-sidebar flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
        {rows === null ? (
          <div aria-label="Loading notes" className="flex flex-col gap-2 px-2 py-1">
            <Skeleton className="h-4 w-4/5" />
            <Skeleton className="h-4 w-3/5" />
          </div>
        ) : (
          <>
            {section("pinned", "Pinned", rows.filter((each) => each.pinned))}
            {section("recents", "Recents", rows.filter((each) => !each.pinned))}
            {rows.length === 0 && !error && !query ? (
              <div className="flex flex-col items-start gap-1 px-2 py-1">
                <p className="text-sm text-quiet-foreground">{NOTE_WORDS.none}</p>
                <NewNote project={project} projects={projects} make={make} render={<Button variant="link-blue" size="inline" />}>
                  <Plus aria-hidden />
                  {NOTE_WORDS.new}
                </NewNote>
              </div>
            ) : (
              (error || rows.length === 0) && (
                <p className={error ? "px-2 py-1 text-sm text-destructive" : "px-2 py-1 text-sm text-faint-foreground"}>
                  {error ?? (query ? NOTE_WORDS.noMatch : NOTE_WORDS.none)}
                </p>
              )
            )}
          </>
        )}
      </div>
    </nav>
  );
}
