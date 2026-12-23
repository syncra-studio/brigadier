// ⌘K: search over projects, sessions, commands and every place of the app, the old app's palette with message text from Rust [D196, D197]; Tab makes it a new session.
import { Autocomplete } from "@base-ui/react/autocomplete";
import { type KeyboardEvent as KeyPress, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../components/dialog";
import { ErrorLine } from "../components/error-line";
import { Kbd } from "../components/kbd";
import { MenuRow } from "../components/menu";
import { ask, useDaemonProjects, useOnline, useRow, useRows } from "../daemon";
import { Chat, MagnifyingGlassSmSearch } from "../icons";
import { HomeDraft } from "../home/home";
import { setHomeDraft, spaceProject, useHomeDraft } from "../home/start";
import { InBar } from "../home/view";
import { useNotes } from "../notes/nav";
import { store, useProfile } from "../onboarding/api";
import { addAndLand, type Candidate, labelOf, useCandidates } from "../projects/adding";
import { CandidateIcon } from "../projects/next-space";
import type { Project } from "../projects/projects";
import { showProject } from "../projects/store";
import { useExtensionNames } from "../settings/plugins";
import { matches } from "../shortcuts";
import { useShown } from "../sidebar/actions";
import { useStored } from "../sidebar/sidebar";
import { ProjectBadge, RowMark } from "../sidebar/row";
import { type SessionRow, statusWords } from "../sidebar/words";
import { openPrInPeek } from "../sidebar/live-pulls-filter";
import { keyNow } from "../shell/history";
import { CHAT, HOME, selectTab, tabsSettled } from "../shell/tab-store";
import { ADD_WORDS } from "../../../shared/projects";
import { pastedPrUrl } from "../../../shared/prs";
import type { Hit } from "../../../shared/rows";
import { type Command, useCommands } from "./commands";
import { closeSheets, openChat, openHome, usePlaces } from "./places";
import { type Group, type Result, results, type Spans, steady } from "./results";
import { ranKey, visit, visits } from "./visits";

/** Rust's search over message text, best first [D72]; rejects with the reason. */
type TextSearch = typeof searchText;

/** Archived chats left out: Settings' Archived has a search of its own. */
const searchText = (q: string) => new Promise<Hit[]>((resolve, reject) => ask({ op: "search", q, live: true }, (frame) => (frame.ok ? resolve(frame.hits) : reject(frame.error))));

const SLOW_MS = 200;

/** `text` with the parts at `at` in semibold. */
function Marked({ text, at = [] }: { text: string; at?: Spans | undefined }) {
  const parts: ReactNode[] = [];
  let from = 0;
  for (const [start, end] of at.toSorted((a, b) => a[0] - b[0])) {
    if (end <= from) continue;
    const begin = Math.max(start, from);
    parts.push(text.slice(from, begin), <span key={begin} className="font-semibold">{text.slice(begin, end)}</span>);
    from = end;
  }
  parts.push(text.slice(from));
  return parts;
}

type Answer = { q: string; hits?: Hit[]; error?: string };

/**
 * The text search for `query`: the latest answer only, asked again when the daemon comes back. A slow answer
 * shows "Searching…" after SLOW_MS; a fast one swaps in place.
 */
function useTextSearch(query: string, search: TextSearch, offline: boolean) {
  const [answer, setAnswer] = useState<Answer>({ q: "" });
  const daemon = useOnline();
  const [slowFor, setSlowFor] = useState("");
  useEffect(() => {
    if (!query || offline) return;
    let current = true;
    const slow = setTimeout(() => current && setSlowFor(query), SLOW_MS);
    const debounce = setTimeout(() => {
      if (!current) return;
      search(query).then(
        (hits) => current && setAnswer({ q: query, hits }),
        (error: unknown) => current && setAnswer({ q: query, error: String(error) }),
      );
    }, 100);
    return () => {
      current = false;
      clearTimeout(slow);
      clearTimeout(debounce);
    };
  }, [query, search, offline, daemon]);
  const answered = answer.q === query;
  const slow = !answered && slowFor === query;
  // Until the new answer, the last one stays rather than flash empty; once slow, "Searching…" says why.
  return { hits: slow || (offline && !answered) ? undefined : answer.hits, answered, error: answered ? answer.error : undefined, settled: answered || offline, slow: slow && !offline };
}

const ROW = "group flex min-h-control-md cursor-pointer items-center gap-3 rounded-control px-2.5 text-sm outline-none select-none highlighted:bg-fill";
const NOTE = "px-2.5 py-1.5 text-sm text-muted-foreground";

/** A row's grey end: what it is or where, then `keys`; on the highlighted row, Open ↵ or `verb` instead of the keys. */
const end = (detail: ReactNode, verb = "Open", keys?: string) => (
  <>
    {detail && <span className="flex items-center gap-2">{detail}</span>}
    {keys && <span className="flex items-center group-data-highlighted:hidden"><Kbd>{keys}</Kbd></span>}
    <span className="hidden items-center gap-1.5 group-data-highlighted:flex">
      {verb}
      <Kbd>↵</Kbd>
    </span>
  </>
);

function ResultRow({ result, projects, rows }: { result: Result; projects: Map<string, Project>; rows: Map<string, SessionRow> }) {
  if (result.kind === "add") return <MenuRow icon={<CandidateIcon candidate={result.candidate} />} title={labelOf(result.candidate)} hint={end(result.candidate.hint, ADD_WORDS.add)} />;
  if (result.kind === "command") {
    const { command, at } = result;
    return <MenuRow icon={command.icon} title={<Marked text={command.title} at={at} />} hint={end(command.place ?? "Command", command.place ? "Open" : "Run", command.keys)} />;
  }
  if (result.kind === "project") {
    const { project, at, count } = result;
    return <MenuRow icon={<ProjectBadge id={project.id} name={project.name} icon={project.icon} colour={project.colour} />} title={<Marked text={project.name} at={at} />} hint={end(`Project · ${count} ${count === 1 ? "chat" : "chats"}`)} />;
  }
  const { row, at, hit } = result;
  const words = statusWords(row);
  const project = row.project === null ? undefined : projects.get(row.project);
  // A worker says whose it is: its lead's name.
  const lead = row.worker && rows.get(row.worker.parent)?.title;
  const detail = (
    <>
      {row.mark && <RowMark mark={row.mark} label={words ?? ""} />}
      {lead || project?.name || "Chat"}
    </>
  );
  const title = <Marked text={row.title} at={at} />;
  // A text match's snippet goes under its title, the end staying at the row's end like every other row's.
  const lines = hit && (
    <span className="flex flex-col py-1">
      <span className="truncate">{title}</span>
      <span className="truncate text-xs text-muted-foreground">
        <Marked text={hit.snippet} at={hit.at} />
      </span>
    </span>
  );
  const icon = project ? <ProjectBadge id={project.id} name={project.name} icon={project.icon} colour={project.colour} /> : <Chat />;
  return <MenuRow icon={icon} title={lines ?? title} hint={end(detail)} />;
}

type PaletteProps = {
  projects: Project[];
  offline: boolean;
  search: TextSearch;
  onOpenSession: (id: string) => void;
  onOpenProject: (id: string) => void;
  /** The project in front, the chat's or Home's. */
  front: Project | undefined;
  onCommand: (command: Command) => void;
  /** Lists the commands and places alone: ⇧⌘P. */
  only: boolean;
  /** Adds a project not added yet and lands in it; none listed without it. */
  onAdd?: (candidate: Candidate) => void;
  /** At the field's end, before esc: the switch to the other mode. */
  hint?: ReactNode;
};

/** The palette's input and results: the old app's, with message text matches under their titles. */
function PaletteBody({ projects, offline, search, onOpenSession, onOpenProject, front, onCommand, only, onAdd, hint }: PaletteProps) {
  const [q, setQ] = useState("");
  const query = q.trim();
  // Where the user was as it opened, so a row keeps its place while they choose.
  const [been] = useState(() => ({ visits: visits(), here: keyNow() }));
  const pulls = been.visits.flatMap(({ key }) => (key.startsWith("pr:") ? [key.slice("pr:".length)] : []));
  // Every row only while it's open; archived ones only for the chat in front's own commands.
  const every = useShown(useRows());
  const rows = every?.filter((row) => !row.archived);
  const commands = [...useCommands(every ?? [], front), ...usePlaces(rows ?? [], projects, front, pulls)];
  const text = useTextSearch(only ? "" : query, search, offline);
  // Typed, the projects not added yet by that name come after the rest.
  const more = useCandidates(onAdd && !only ? query : "", false).order.slice(0, 5);
  const order = useRef({ query, only, of: new Map<string, number>() });
  if (order.current.query !== query || order.current.only !== only) order.current = { query, only, of: new Map() };
  const found = rows ? steady(results({ rows, projects, commands, only, ...been }, query, onAdd && !only ? more : [], (!only && text.hits) || []), order.current.of) : [];
  // The last answer's matches stay under the new query's names till its own land, never first, where Enter opens one.
  const groups = !text.answered && found[0]?.value === "In messages" ? [] : found;
  const projectOf = new Map(projects.map((project) => [project.id, project]));
  const rowOf = new Map((every ?? []).map((row) => [row.id, row]));
  const choose = (result: Result) =>
    result.kind === "project" ? onOpenProject(result.id) : result.kind === "command" ? (visit(ranKey(result.id)), onCommand(result.command)) : result.kind === "add" ? onAdd?.(result.candidate) : onOpenSession(result.id);
  return (
    <Autocomplete.Root open inline items={groups} filter={null} value={q} itemToStringValue={(result: Result) => result.id} autoHighlight="always" keepHighlight
      // Only typing changes the query; a pasted PR link opens in Peek at once.
      onValueChange={(value, details) => {
        if (details.reason !== "input-change") return;
        const pr = !only && pastedPrUrl(value);
        if (pr) (closeSearch(), openPrInPeek(pr));
        else setQ(value);
      }}
    >
      <div className="flex h-15 items-center gap-3 border-b border-divider px-5">
        <MagnifyingGlassSmSearch className="size-icon-lg shrink-0 text-muted-foreground" />
        <Autocomplete.Input
          aria-label="Search"
          placeholder={only ? "Search commands" : "Search chats, pages, settings and commands"}
          className="min-w-0 flex-1 bg-transparent text-lg text-foreground outline-none placeholder:text-muted-foreground"
        />
        {hint}
        <Kbd>esc</Kbd>
      </div>
      <div className="flex max-h-105 flex-col gap-1.5 overflow-y-auto px-2 pt-2 pb-2.5">
        {groups.length > 0 && (
          <Autocomplete.List className="flex flex-col gap-1.5">
            {(group: Group) => (
              <Autocomplete.Group key={group.value} items={group.items} className="flex flex-col gap-px">
                <Autocomplete.GroupLabel className="px-2.5 pt-2 pb-1.5 text-xs font-medium text-muted-foreground">{group.value}</Autocomplete.GroupLabel>
                <Autocomplete.Collection>
                  {(result: Result) => (
                    <Autocomplete.Item key={`${result.kind}:${result.id}`} value={result} onClick={() => choose(result)} className={ROW}>
                      <ResultRow result={result} projects={projectOf} rows={rowOf} />
                    </Autocomplete.Item>
                  )}
                </Autocomplete.Collection>
              </Autocomplete.Group>
            )}
          </Autocomplete.List>
        )}
        {rows === undefined ? (
          <p className={NOTE}>Loading chats…</p>
        ) : query && offline && !only ? (
          <p className={NOTE}>Searching titles only · reconnecting…</p>
        ) : text.slow ? (
          <p className={NOTE}>Searching…</p>
        ) : (
          groups.length === 0 &&
          (text.settled || only || !query) && (
            <p className="px-3 py-6 text-center text-sm text-muted-foreground">{query ? `Nothing matches “${query}”.` : "Nothing here yet."}</p>
          )
        )}
        <ErrorLine error={text.error && `Couldn't search messages · ${text.error}`} className="px-2.5 py-1.5" />
      </div>
    </Autocomplete.Root>
  );
}

const PALETTE_FRAME = "max-w-palette gap-0 p-0";
const PALETTE_TOP = "top-1/5";
type Mode = "search" | "new";

/** The switch to the other mode, as the owner chose it: a faint Tab key and that mode's name; a click switches too. */
function ModeHint({ mode, onSwitch }: { mode: Mode; onSwitch: () => void }) {
  return (
    <button type="button" tabIndex={-1} onClick={onSwitch} className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-control text-xs text-faint-foreground hover:text-muted-foreground focus-visible:focus-ring">
      <Kbd>tab</Kbd>
      {mode === "new" ? "Search" : "New chat"}
    </button>
  );
}

/** New session: Home's composer alone on the space's draft, its last picked project, which a pick here keeps for it and
 *  Home. */
function NewSession({ hint }: { hint: ReactNode }) {
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    setHomeDraft({ project: spaceProject() });
    setReady(true);
  }, []);
  const ends = { end: <>{hint}<Kbd>esc</Kbd></> };
  return ready && (
    <InBar.Provider value={ends}>
      <div className="commander-composer">
        <HomeDraft />
      </div>
    </InBar.Provider>
  );
}

/** The mode's field takes focus two frames on: the dialog puts it on itself, a frame on, as the old field leaves. */
const focusField = () => {
  const field = () => document.querySelector<HTMLElement>("[data-slot=dialog-content] :is(input:not([type=file]), [contenteditable=true])")?.focus();
  requestAnimationFrame(() => requestAnimationFrame(field));
};
/** Whether Tab is New chat's own: a `/` or `@` menu is open, the caret is in a list, or the keyboard is on a picker, not in the message. */
const tabIsComposers = (target: EventTarget) => {
  // In an empty item the caret is on the item itself, not in its text.
  const caret = getSelection()?.anchorNode;
  const inList = (caret instanceof Element ? caret : caret?.parentElement)?.closest("[contenteditable] li");
  return !(target instanceof HTMLElement && target.isContentEditable) || document.querySelector('[role="listbox"]:not(:empty)') !== null || Boolean(inList);
};

/**
 * The palette as a glass bar a fifth of the way down the window; choosing a result closes it. It is there at once: a
 * glass fading in shows the sharp page through it until the fade ends. Tab switches it to a new session and back.
 */
function SearchPalette({ open, onOpenChange, mode, onMode, ...props }: Omit<PaletteProps, "onCommand" | "hint"> & { open: boolean; onOpenChange: (open: boolean) => void; mode: Mode; onMode: () => void }) {
  const close = <T,>(then: (id: T) => void) => (id: T) => {
    onOpenChange(false);
    then(id);
  };
  // A command runs once the palette is gone and the keyboard is back where it was: some put it in a field, and no key
  // works under a dialog.
  const chosen = useRef<Command>(undefined);
  const swap = () => (onMode(), focusField());
  const hint = <ModeHint mode={mode} onSwitch={swap} />;
  // Taken before the field or the dialog's focus trap moves focus with it.
  const tab = (event: KeyPress) => {
    if (event.key !== "Tab" || event.shiftKey || event.metaKey || event.altKey || event.ctrlKey || event.nativeEvent.isComposing) return;
    if (mode === "new" && tabIsComposers(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    swap();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(now) => {
        if (now) return;
        const command = chosen.current;
        chosen.current = undefined;
        // A frame on, the dialog is out of the page: still in it, the tab and archive keys stay off.
        if (!command) return;
        requestAnimationFrame(() => {
          if (command.place) closeSheets();
          command.run();
        });
      }}
    >
      {/* New session's field first, not the + before it. */}
      <DialogContent showCloseButton={false} frame={PALETTE_FRAME} top={PALETTE_TOP} className="transition-none!" onKeyDownCapture={tab} initialFocus={() => document.querySelector<HTMLElement>(".commander-composer [contenteditable]") ?? true}>
        <DialogTitle className="sr-only">{mode === "new" ? "New chat" : "Search"}</DialogTitle>
        <DialogDescription className="sr-only">{mode === "new" ? "Say what to build and start a chat in the project." : "Find projects, chats, pages, settings and commands by name, or chats by what was said in them."}</DialogDescription>
        {open && (mode === "new" ? <NewSession hint={hint} /> : <PaletteBody {...props} hint={hint} onOpenSession={close(props.onOpenSession)} onOpenProject={close(props.onOpenProject)} onCommand={close((command) => (chosen.current = command))} onAdd={props.onAdd && close(props.onAdd)} />)}
      </DialogContent>
    </Dialog>
  );
}

// Open, in the mode Tab last left it, or on the commands alone.
const opened = store<false | "search" | "commands">(false);
/** Opens the palette: ⌘K, or the sidebar's Search. */
export const openSearch = () => opened.set("search");
/** Closes it: ⌘N on Home, where the hash doesn't change. */
export const closeSearch = () => opened.set(false);

/** How many of the places last visited are read before it opens. */
const AHEAD = 20;
/** Keeps every note, or extension, read while one is among the places last visited: one read late would go last in Recent. */
const NotesAhead = ({ projects }: { projects: Project[] }) => (useNotes(["", ...projects.map((each) => each.id)], ""), null);
const ExtensionsAhead = () => (useExtensionNames(), null);

/**
 * The palette over every screen after onboarding, mounted once [D196]. A session opens its thread; a project opens
 * Home's form in it and shows it in the sidebar, as the old app did.
 */
export function GlobalSearch() {
  const online = useOnline();
  const projects = useDaemonProjects();
  const open = opened.use();
  const { hash } = window.location;
  const thread = useRow(hash.startsWith("#thread/") ? decodeURIComponent(hash.slice("#thread/".length)) : undefined);
  const only = open === "commands";
  const [kept, keep] = useStored<Mode>("commander.mode", "search");
  const mode = only ? "search" : kept;
  const home = useHomeDraft().project;
  const onboarded = useProfile().value?.onboarded;
  // Heard from the start: a press while the app still loads opens it as soon as it can show.
  useEffect(() => {
    if (onboarded === false) return closeSearch();
    const onKeyDown = (event: KeyboardEvent) => {
      const to = matches(event, "search") ? "search" : matches(event, "command-palette") ? "commands" : null;
      // A terminal's ⌘K clears it.
      if (!to || (to === "search" && (event.target as HTMLElement).closest?.(".xterm"))) return;
      event.preventDefault();
      const now = opened.get();
      // Open, its key closes it, the draft kept as on Esc; ⇧⌘P turns an open one to the commands. Not on screen yet, pressed again it still opens.
      opened.set(onboarded && (now === to || (now && to === "search")) ? false : to);
      if (now && opened.get()) focusField();
    };
    // Before the page: an open menu's own field (the spaces') keeps every key it hears.
    addEventListener("keydown", onKeyDown, true);
    return () => removeEventListener("keydown", onKeyDown, true);
  }, [onboarded]);
  // The tabs last visited may be of chats not opened this run: read ahead, so Recent has them as it opens.
  useEffect(() => {
    if (!onboarded || !online) return;
    const tabs = visits().slice(0, AHEAD).filter(({ key }) => key.startsWith("tab:"));
    for (const owner of new Set(tabs.map(({ key }) => key.slice("tab:".length, key.lastIndexOf(":"))))) void tabsSettled(owner);
  }, [onboarded, online]);
  // A new session started from it, or anything else that leaves the page, closes it.
  useEffect(() => {
    if (!open) return;
    const close = () => opened.set(false);
    addEventListener("hashchange", close);
    return () => removeEventListener("hashchange", close);
  }, [open]);
  // Looked at again as the user moves on or opens it.
  const last = useMemo(() => visits().slice(0, AHEAD), [hash, open]);
  if (!onboarded) return null;
  const inFront = hash.startsWith("#thread/") ? thread?.project : hash === "" ? home : null;
  return (
    <>
      {online && projects && last.some(({ key }) => key.startsWith("note:")) && <NotesAhead projects={projects} />}
      {last.some(({ key }) => key.startsWith("extension:")) && <ExtensionsAhead />}
      <SearchPalette
        open={open !== false}
        onOpenChange={(now) => opened.set(now && "search")}
        mode={mode}
        onMode={() => {
          keep(mode === "new" ? "search" : "new");
          opened.set("search");
        }}
        projects={projects ?? []}
        offline={!online}
        search={searchText}
        // The chat itself, whichever of its tabs was in front: a tab has a row of its own.
        onOpenSession={(id) => (closeSheets(), selectTab(id, CHAT), openChat(id))}
        onOpenProject={(id) => {
          openHome(id);
          showProject(id, false);
          selectTab(HOME, CHAT);
        }}
        front={projects?.find((each) => each.id === inFront)}
        only={only}
        onAdd={(candidate) => void addAndLand(candidate)}
      />
    </>
  );
}

