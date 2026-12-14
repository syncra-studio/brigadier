// ⌘K: search over projects and sessions, the old app's palette with message text from Rust [D196, D197]; Tab makes it a new session.
import { Autocomplete } from "@base-ui/react/autocomplete";
import { type KeyboardEvent as KeyPress, type ReactNode, useEffect, useLayoutEffect, useState } from "react";

import { Badge } from "../components/badge";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../components/dialog";
import { ErrorLine } from "../components/error-line";
import { Kbd } from "../components/kbd";
import { MenuRow } from "../components/menu";
import { NavBadge } from "../components/nav";
import { ask, useDaemon } from "../daemon";
import { Folder, MagnifyingGlassSmSearch, Pin, PlayTriangle, Terminal } from "../icons";
import { HomeDraft } from "../home/home";
import { newSession, setHomeDraft, spaceProject, useHomeDraft } from "../home/start";
import { InBar } from "../home/view";
import { store, useProfile } from "../onboarding/api";
import { startTour } from "../onboarding/tour";
import { openFeedback } from "../feedback/state";
import { openMorning } from "../overnight/route";
import { addAndLand, type Candidate, labelOf, useCandidates } from "../projects/adding";
import { CandidateIcon } from "../projects/next-space";
import { openAddProject, showProject } from "../projects/store";
import { prCommands, runPrCommand } from "../panel/create-pr";
import { toggleSummary } from "../shell/right-panel";
import { matches } from "../shortcuts";
import { settingsPage } from "../settings/pages";
import { openSettings } from "../settings/shell";
import { openAppPage, PageChip, pinCommands, runPinCommand } from "../sidebar/pins";
import { useShown } from "../sidebar/actions";
import { useStored } from "../sidebar/sidebar";
import { RowMark } from "../sidebar/row";
import { type Project, type SessionRow, statusWords } from "../sidebar/words";
import { ADD_WORDS } from "../../../shared/projects";
import type { Hit } from "../../../shared/rows";
import { APP_PAGES, type AppPagePinId } from "../../../shared/pins";

;
/** Rust's search over message text, best first [D72]; rejects with the reason. */
type TextSearch = (q: string) => Promise<Hit[]>;
/** ⌘K lists an archived row last, tagged [D197]. */
type PaletteRow = SessionRow;

const searchText: TextSearch = (q) =>
  new Promise((resolve, reject) => ask({ op: "search", q }, (frame) => (frame.ok ? resolve(frame.hits) : reject(frame.error))));

const MAX = 50;
const SLOW_MS = 200;
const WORD = /[\p{L}\p{N}\p{M}]+/gu;
const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * Where each typed word starts a word of `text`, as the index matches message text (case and accents aside, word
 * starts only) [D72]; null when one doesn't.
 */
function wordStarts(text: string, query: string): [number, number][] | null {
  const words = fold(query).match(WORD);
  if (!words) return null;
  const tokens = [...text.matchAll(WORD)];
  const at: [number, number][] = [];
  for (const word of words) {
    const token = tokens.find((each) => fold(each[0]).startsWith(word));
    if (!token) return null;
    let end = 1;
    while (fold(token[0].slice(0, end)).length < word.length) end++;
    at.push([token.index, token.index + end]);
  }
  return at;
}

/** `text` with the parts at `at` in semibold. */
function Marked({ text, at }: { text: string; at: [number, number][] }) {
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

type Result =
  | { kind: "project"; id: string; project: Project; at: [number, number][]; count: number }
  | { kind: "session"; id: string; row: PaletteRow; at?: [number, number][]; hit?: Hit }
  | { kind: "command"; id: string; title: string; page?: AppPagePinId; at?: [number, number][] }
  | { kind: "add"; id: string; candidate: Candidate };
type Group = { value: "Projects" | "Chats" | "Commands" | typeof ADD_WORDS.notAdded; items: Result[] };

/** What ⌘K runs besides opening things [D3109], the app's pages as their pins; the session in front's PR commands join them [D170]. */
const COMMANDS: { id: string; title: string; page?: AppPagePinId; also?: string }[] = [
  { id: "tour", title: "Take the tour" },
  { id: "feedback", title: "Send feedback", also: "bug report issue problem idea" },
  { id: "summary", title: "Toggle summary" },
  { id: "morning", title: "Morning summary", also: "overnight compare receipt verdict" },
  { id: "settings", title: "Settings" },
  { id: "add-project", title: "Add project…", also: "repo folder clone github" },
  ...APP_PAGES.map((each) => ({ id: `page:${each.page}`, title: each.label, page: each.page })),
];

const byLastSend = (a: { row: PaletteRow }, b: { row: PaletteRow }) => b.row.sent - a.row.sent;
const archivedLast = (a: { row: PaletteRow }, b: { row: PaletteRow }) => Number(Boolean(a.row.archived)) - Number(Boolean(b.row.archived));

/**
 * Empty: recent sessions, those needing you first. Typed: projects and sessions by title from memory at once, then
 * sessions by message text as Rust answers, each once; archived ones last [D196, D197]. Commands come last, all of
 * them when empty, else those whose title matches [D3109].
 */
function results(rows: PaletteRow[], projects: Project[], query: string, hits: Hit[] | undefined): Group[] {
  const commands: Group = {
    value: "Commands",
    items: [...COMMANDS, ...prCommands(), ...pinCommands()].flatMap((command) => {
      // Its other words find it too; only the title's are marked.
      const at = query.trim() ? wordStarts(`${command.title} ${"also" in command ? command.also : ""}`, query)?.filter(([start]) => start < command.title.length) : [];
      return at ? [{ kind: "command" as const, ...command, at }] : [];
    }),
  };
  if (!query.trim()) {
    const needs = (each: { row: PaletteRow }) => Number(each.row.mark === "needs");
    const recent = rows.map((row) => ({ kind: "session" as const, id: row.id, row }));
    const sessions: Group = { value: "Chats", items: recent.toSorted((a, b) => archivedLast(a, b) || needs(b) - needs(a) || byLastSend(a, b)).slice(0, MAX) };
    return [sessions, commands].filter((group) => group.items.length > 0);
  }
  const named = projects
    .flatMap((project) => {
      const at = wordStarts(project.name, query);
      const count = rows.filter((row) => row.project === project.id && !row.archived).length;
      return at ? [{ kind: "project" as const, id: project.id, project, at, count }] : [];
    })
    .toSorted((a, b) => a.project.name.localeCompare(b.project.name));
  const titled = rows
    .flatMap((row) => {
      const at = wordStarts(row.title, query);
      return at ? [{ kind: "session" as const, id: row.id, row, at }] : [];
    })
    .toSorted(byLastSend);
  const shown = new Set(titled.map((each) => each.id));
  const byId = new Map(rows.map((row) => [row.id, row]));
  const texted = (hits ?? []).flatMap((hit) => {
    const row = byId.get(hit.id);
    return row && !shown.has(hit.id) ? [{ kind: "session" as const, id: hit.id, row, hit }] : [];
  });
  const groups: Group[] = [
    { value: "Projects", items: named.slice(0, MAX) },
    { value: "Chats", items: [...titled, ...texted].toSorted(archivedLast).slice(0, MAX) },
    commands,
  ];
  return groups.filter((group) => group.items.length > 0);
}

type Answer = { q: string; hits?: Hit[]; error?: string };

/**
 * The text search for `query`: the latest answer only, asked again when the daemon comes back. A slow answer
 * shows "Searching…" after SLOW_MS; a fast one swaps in place.
 */
function useTextSearch(query: string, search: TextSearch, offline: boolean) {
  const [answer, setAnswer] = useState<Answer>({ q: "" });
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
  }, [query, search, offline]);
  const answered = answer.q === query;
  const slow = !answered && slowFor === query;
  // Until the new answer, the last one stays rather than flash empty; once slow, "Searching…" says why.
  return { hits: slow ? undefined : answer.hits, error: answered ? answer.error : undefined, settled: answered || offline, slow: slow && !offline };
}

const ROW = "group flex min-h-control-md cursor-pointer items-center gap-3 rounded-control px-2.5 text-sm outline-none select-none highlighted:bg-fill";
const NOTE = "px-2.5 py-1.5 text-sm text-muted-foreground";

/** A row's grey end; the highlighted row says Open ↵ instead, or `verb`. */
const end = (detail: ReactNode, verb = "Open") => (
  <>
    <span className="flex items-center gap-2 group-data-highlighted:hidden">{detail}</span>
    <span className="hidden items-center gap-1.5 group-data-highlighted:flex">
      {verb}
      <Kbd>↵</Kbd>
    </span>
  </>
);

function ResultRow({ result, projects }: { result: Result; projects: Map<string, Project> }) {
  if (result.kind === "add") return <MenuRow icon={<CandidateIcon candidate={result.candidate} />} title={labelOf(result.candidate)} hint={end(result.candidate.hint, ADD_WORDS.add)} />;
  if (result.kind === "command") {
    const icon = result.page ? <PageChip page={result.page} /> : result.id === "settings" ? <SettingsChip /> : result.id.startsWith("pin:") ? <Pin /> : <PlayTriangle />;
    return <MenuRow icon={icon} title={<Marked text={result.title} at={result.at ?? []} />} hint={end(null)} />;
  }
  if (result.kind === "project") {
    const { project, at, count } = result;
    return <MenuRow icon={<Folder />} title={<Marked text={project.name} at={at} />} hint={end(`${count} ${count === 1 ? "chat" : "chats"}`)} />;
  }
  const { row, at, hit } = result;
  const words = statusWords(row);
  const detail = (
    <>
      {!!row.archived && <Badge variant="secondary">Archived</Badge>}
      {row.mark && <RowMark mark={row.mark} label={words ?? ""} />}
      {row.project !== null && projects.get(row.project)?.name}
    </>
  );
  const title = at ? <Marked text={row.title} at={at} /> : row.title;
  // A text match's snippet goes under its title, the end staying at the row's end like every other row's.
  const lines = hit && (
    <span className="flex flex-col py-1">
      <span className="truncate">{title}</span>
      <span className="truncate text-xs text-muted-foreground">
        <Marked text={hit.snippet} at={hit.at} />
      </span>
    </span>
  );
  return <MenuRow icon={<Terminal />} title={lines ?? title} hint={end(detail)} />;
}

type PaletteProps = {
  /** undefined until the first list arrives. */
  rows: PaletteRow[] | undefined;
  projects: Project[];
  offline: boolean;
  search: TextSearch;
  onOpenSession: (id: string) => void;
  onOpenProject: (id: string) => void;
  /** Runs a command; none listed without it. */
  onCommand?: (id: string) => void;
  /** Adds a project not added yet and lands in it; none listed without it. */
  onAdd?: (candidate: Candidate) => void;
  /** At the field's end, before esc: the switch to the other mode. */
  hint?: ReactNode;
};

/** The palette's input and results: the old app's, with message text matches under their titles. */
function PaletteBody({ rows, projects, offline, search, onOpenSession, onOpenProject, onCommand, onAdd, hint }: PaletteProps) {
  const [q, setQ] = useState("");
  const query = q.trim();
  const text = useTextSearch(query, search, offline);
  // Typed, the projects not added yet by that name come last.
  const more = useCandidates(onAdd ? query : "", false).order.slice(0, 5);
  const adds: Group[] = onAdd && query && more.length > 0 ? [{ value: ADD_WORDS.notAdded, items: more.map((candidate) => ({ kind: "add", id: candidate.key, candidate })) }] : [];
  const groups = rows ? [...results(rows, projects, q, text.hits).filter((group) => onCommand || group.value !== "Commands"), ...adds] : [];
  const projectOf = new Map(projects.map((project) => [project.id, project]));
  const choose = (result: Result) =>
    result.kind === "project" ? onOpenProject(result.id) : result.kind === "command" ? onCommand?.(result.id) : result.kind === "add" ? onAdd?.(result.candidate) : onOpenSession(result.id);
  return (
    <Autocomplete.Root
      open
      inline
      items={groups}
      filter={null}
      value={q}
      // Only typing changes the query: picking a row doesn't type its title in as the palette closes.
      onValueChange={(value, details) => details.reason === "input-change" && setQ(value)}
      itemToStringValue={(result: Result) => result.id}
      autoHighlight="always"
      keepHighlight
    >
      <div className="flex h-15 items-center gap-3 border-b border-divider px-5">
        <MagnifyingGlassSmSearch className="size-icon-lg shrink-0 text-muted-foreground" />
        <Autocomplete.Input
          aria-label="Search"
          placeholder="Search projects, chats and commands"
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
                      <ResultRow result={result} projects={projectOf} />
                    </Autocomplete.Item>
                  )}
                </Autocomplete.Collection>
              </Autocomplete.Group>
            )}
          </Autocomplete.List>
        )}
        {rows === undefined ? (
          <p className={NOTE}>Loading chats…</p>
        ) : query && offline ? (
          <p className={NOTE}>Searching titles only · reconnecting…</p>
        ) : text.slow ? (
          <p className={NOTE}>Searching…</p>
        ) : (
          groups.length === 0 &&
          (text.settled || !query) && (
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

/** New session: Home's composer alone on the space's draft, the one Home shows there; the draft open before comes back as it closes. */
function NewSession({ hint }: { hint: ReactNode }) {
  const was = useHomeDraft();
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    setHomeDraft({ project: spaceProject(), review: undefined });
    setReady(true);
    return () => setHomeDraft({ project: was.project, review: was.review });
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

/**
 * The palette as a glass bar a fifth of the way down the window; choosing a result closes it. It is there at once: a
 * glass fading in shows the sharp page through it until the fade ends. With `onMode`, Tab switches it to a new session.
 */
function SearchPalette({ open, onOpenChange, mode = "search", onMode, ...props }: PaletteProps & { open: boolean; onOpenChange: (open: boolean) => void; mode?: Mode; onMode?: () => void }) {
  const close = <T,>(then: (id: T) => void) => (id: T) => {
    onOpenChange(false);
    then(id);
  };
  // The mode's field takes focus two frames on: the dialog puts it on itself, a frame on, as the old field leaves.
  const field = () => document.querySelector<HTMLElement>("[data-slot=dialog-content] :is(input, [contenteditable=true])")?.focus();
  const swap = onMode && (() => (onMode(), requestAnimationFrame(() => requestAnimationFrame(field))));
  const hint = swap && <ModeHint mode={mode} onSwitch={swap} />;
  // Taken before the field or the dialog's focus trap moves focus with it.
  const tab = (event: KeyPress) => {
    if (!swap || event.key !== "Tab" || event.shiftKey || event.metaKey || event.altKey || event.ctrlKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    swap();
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* New session's field first, not the + before it. */}
      <DialogContent showCloseButton={false} frame={PALETTE_FRAME} top={PALETTE_TOP} className="transition-none!" onKeyDownCapture={tab} initialFocus={() => document.querySelector<HTMLElement>(".commander-composer [contenteditable]") ?? true}>
        <DialogTitle className="sr-only">{mode === "new" ? "New chat" : "Search"}</DialogTitle>
        <DialogDescription className="sr-only">{mode === "new" ? "Say what to build and start a chat in the project." : "Find projects and chats by title or by what was said in them."}</DialogDescription>
        {open && (mode === "new" ? <NewSession hint={hint} /> : <PaletteBody {...props} hint={hint} onOpenSession={close(props.onOpenSession)} onOpenProject={close(props.onOpenProject)} onCommand={props.onCommand && close(props.onCommand)} onAdd={props.onAdd && close(props.onAdd)} />)}
      </DialogContent>
    </Dialog>
  );
}

// Open, in the mode Tab last left it.
const opened = store(false);
/** Opens the palette: ⌘K, or the sidebar's Search. */
export const openSearch = () => opened.set(true);
/** Closes it: ⌘N on Home, where the hash doesn't change. */
export const closeSearch = () => opened.set(false);

/**
 * The palette over every screen after onboarding, mounted once [D196]. A session opens its thread; a project opens
 * Home's form in it and shows it in the sidebar, as the old app did.
 */
export function GlobalSearch() {
  const { daemon, rows, projects } = useDaemon();
  // An archived worker is its parent's, no chat of its own [D3012].
  const shown = useShown(rows)?.filter((row) => !(row.archived && row.worker));
  const open = opened.use();
  const [mode, keep] = useStored<Mode>("commander.mode", "search");
  const onboarded = useProfile().value?.onboarded;
  useEffect(() => {
    if (!onboarded) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!matches(event, "search")) return;
      event.preventDefault();
      // Open, it closes, the draft kept as on Esc.
      opened.set(!opened.get());
    };
    addEventListener("keydown", onKeyDown);
    return () => removeEventListener("keydown", onKeyDown);
  }, [onboarded]);
  // A new session started from it, or anything else that leaves the page, closes it.
  useEffect(() => {
    if (!open) return;
    const close = () => opened.set(false);
    addEventListener("hashchange", close);
    return () => removeEventListener("hashchange", close);
  }, [open]);
  if (!onboarded) return null;
  return (
    <SearchPalette
      open={open}
      onOpenChange={opened.set}
      mode={mode}
      onMode={() => {
        keep(mode === "new" ? "search" : "new");
        opened.set(true);
      }}
      rows={shown}
      projects={projects ?? []}
      offline={!daemon}
      search={searchText}
      onOpenSession={(id) => (window.location.hash = `#thread/${encodeURIComponent(id)}`)}
      onOpenProject={(id) => {
        newSession(id);
        showProject(id, false);
      }}
      onCommand={(id) =>
        runPrCommand(id) || runPinCommand(id) || (id === "feedback" ? void openFeedback() : id === "morning" ? openMorning() : id === "add-project" ? openAddProject() : id === "summary" ? toggleSummary() : id === "settings" ? openSettings("general") : id.startsWith("page:") ? openAppPage(id.slice(5) as AppPagePinId) : startTour())
      }
      onAdd={(candidate) => void addAndLand(candidate)}
    />
  );
}

// Looked up on draw: SETTINGS_PAGES is not built yet when this module loads (import cycle).
function SettingsChip() {
  const { icon, tone } = settingsPage("general");
  return <NavBadge icon={icon} tone={tone} />;
}
