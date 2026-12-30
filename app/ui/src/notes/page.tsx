import "../note/page.css";

import { Fragment, type KeyboardEvent, memo, type ReactNode, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";

import { useNow } from "../accounts/api";
import { Button } from "../components/button";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../components/menu";
import { RowAction } from "../components/row-action";
import { Skeleton } from "../components/skeleton";
import { showToast } from "../components/toast";
import { useDaemonStatus } from "../daemon";
import { ChevronDown, DotsHorizontal, Plus } from "../icons";
import { StickyNote } from "../icons/tab";
import { setNoteEmoji, setNoteTitle } from "../note/meta";
import { runNote } from "../note/run";
import { copyNote, downloadNote, NO_PROJECT, NoteFileItems, ProjectItems } from "../note/top-bar";
import { useProjects } from "../projects/projects";
import { failure } from "../session/composer";
import { HOME } from "../shell/tab-store";
import { ProjectBadge } from "../sidebar/row";
import { NOTE_WORDS, noteGroups, noteTime, splitHead, UNTITLED_NOTE } from "../../../shared/notes";
import { type NoteRow, readNotes, removeNote, useNotes } from "./nav";
import { newNote, openNote, shownProject } from "./route";
import { Starters } from "./starters";

type Project = NonNullable<ReturnType<typeof useProjects>>[number];

/** The project and the time, at every row's end, with the place its ⋯ keeps after them. */
const META = "flex w-47 shrink-0 items-center gap-3 pe-8 @max-card-narrow/notes:w-auto";
/** A one-line row's shape and hover. */
const LINE = "-mx-3 rounded-surface transition-colors duration-500 hover:bg-fill-faint hover:duration-0";

const Label = ({ children, className }: { children: ReactNode; className?: string }) => <h2 className={cx("flex h-8 items-center text-label text-muted-foreground", className)}>{children}</h2>;

function open(row: NoteRow): void {
  // Its tab is named at once, before it's read.
  setNoteTitle(row.id, row.title);
  setNoteEmoji(row.id, splitHead(row.head).emoji);
  openNote({ project: row.project, note: row.id });
}

const run = (row: NoteRow, args: string[]) => runNote(HOME, row.project || null, args, NotesPage).then((reply) => (reply.ok || showToast(failure(reply), { tone: "error" }), reply));
const whole = (row: NoteRow, then: (content: Parameters<typeof copyNote>[0]) => void) => void run(row, ["read", row.id]).then((reply) => reply.ok && then({ ...splitHead(reply.head), body: reply.body }));

function Items({ row }: { row: NoteRow }) {
  const label = row.title || UNTITLED_NOTE;
  return (
    <NoteFileItems
      place={{ kind: "note", project: row.project, note: row.id, label, emoji: splitHead(row.head).emoji }}
      onMove={(to) => to !== row.project && void run(row, ["move", row.id, to])}
      onCopy={() => whole(row, (content) => void copyNote(content).then((said) => showToast(said)))}
      onDownload={() => whole(row, (content) => downloadNote(content, label))}
      onDelete={() => removeNote(row)}
    />
  );
}

/** One note: its name, its words, its project and its time, each on the same edge down the whole page. `big`: today's; `picked`: with the arrow keys. */
const Entry = memo(function Entry({ row, project, time, big = false, picked = false }: { row: NoteRow; project: Project | undefined; time: string; big?: boolean; picked?: boolean }) {
  const { emoji } = splitHead(row.head);
  const name = row.title || UNTITLED_NOTE;
  const at = useRef<HTMLElement>(null);
  useEffect(() => {
    if (picked) at.current?.scrollIntoView({ block: "nearest" });
  }, [picked]);
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<article ref={at} className={cx("group/row relative has-data-popup-open:bg-fill-faint", big ? "-mx-6 rounded-composer transition-colors hover:bg-fill-faint" : LINE, picked && "bg-fill-faint")} />}>
        <button
          type="button"
          onClick={() => open(row)}
          className={cx("flex w-full cursor-pointer gap-8 text-start text-base focus-visible:focus-ring @max-settings/notes:gap-x-5", big ? "items-start rounded-composer px-6 py-5 @max-reading/notes:flex-wrap @max-reading/notes:gap-y-1" : "h-10 items-center rounded-surface px-3")}
        >
          <span className={cx("flex w-84 shrink-0 gap-3 @max-settings/notes:w-60 @max-reading/notes:w-0 @max-reading/notes:flex-1", big ? "text-xl font-semibold tracking-tight text-balance" : "items-center font-medium")}>
            <span aria-hidden className={cx("-ms-0.5 flex size-5 shrink-0 items-center justify-center", emoji ? "text-base leading-none" : "text-faint-foreground", big && "mt-1 tracking-normal")}>{emoji ?? <StickyNote className="size-icon-md" />}</span>
            <span className={cx("min-w-0", big ? "line-clamp-3 wrap-anywhere" : "truncate")}>{name}</span>
          </span>
          <span className={cx("min-w-0 flex-1 text-muted-foreground", big ? "mt-1 line-clamp-3 wrap-anywhere @max-reading/notes:order-last @max-reading/notes:basis-full @max-reading/notes:ps-7.5 @max-reading/notes:pe-8" : "truncate @max-reading/notes:hidden")}>{row.match ?? row.preview}</span>
          <span className={cx(META, big && "h-8", "text-label text-muted-foreground")}>
            <span className="flex min-w-0 flex-1 items-center gap-2">
              <ProjectBadge {...project} name={project?.name ?? null} />
              <span className="truncate @max-card-narrow/notes:sr-only">{project?.name ?? NO_PROJECT}</span>
            </span>
            <span className="shrink-0 tabular-nums">{time}</span>
          </span>
        </button>
        <span className={cx("absolute flex items-center", big ? "end-5 top-6.25" : "inset-y-0 end-2")}>
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger render={<RowAction thread aria-label={`${name} actions`} />}>
              <DotsHorizontal />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <Items row={row} />
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <Items row={row} />
      </ContextMenuContent>
    </ContextMenu>
  );
});

const notesOf = (n: number) => (n === 1 ? "1 note" : `${n} notes`);

/** Notes, the page its tabs start from: its headline finds a note or starts one, over every project's notes. */
export function NotesPage({ active = true }: { active?: boolean }) {
  const { daemon } = useDaemonStatus();
  const projects = useProjects();
  const filter = shownProject.use();
  // One removed since takes its filter with it.
  const project = filter === null || filter === "" || projects?.some((each) => each.id === filter) ? filter : null;
  useEffect(() => {
    if (projects && project !== filter) shownProject.set(null);
  }, [projects, project, filter]);
  const ids = useMemo(() => (project !== null ? [project] : projects ? [...projects.filter((each) => !each.pending).map((each) => each.id), ""] : []), [projects, project]);
  const [words, setWords] = useState("");
  const [at, setAt] = useState(0);
  const [showsOlder, setShowsOlder] = useState(false);
  // Enter came before the answer did: it opens what's found then.
  const [enters, setEnters] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (active) field.current?.focus({ preventScroll: true });
  }, [active]);
  const asked = words.trim();
  const { rows, error } = useNotes(ids, "", active);
  const answer = useNotes(ids, asked, active);
  const searching = Boolean(asked) && Boolean(daemon) && answer.rows === null && !answer.error;
  // What's shown here matches at once; Rust looks through the whole of every note.
  const found = useMemo(() => (!asked ? [] : (answer.rows ?? rows?.filter((row) => `${row.title} ${row.preview}`.toLowerCase().includes(asked.toLowerCase())) ?? [])), [asked, answer.rows, rows]);
  const picked = Math.min(at, found.length);

  const now = useNow();
  const day = new Date(now).toDateString();
  const groups = useMemo(() => noteGroups(rows ?? [], now), [rows, day]); // eslint-disable-line react-hooks/exhaustive-deps
  const recent = groups.filter((group) => !group.older);
  // With none from this month there's nothing to keep the older ones back for.
  const shown = showsOlder || recent.length === 0 ? groups : recent;
  const hidden = groups.slice(shown.length).reduce((sum, group) => sum + group.notes.length, 0);

  const projectOf = useMemo(() => new Map(projects?.map((each) => [each.id, each])), [projects]);
  const type = (to: string) => (setWords(to), setAt(0), setEnters(false));
  const start = () => (newNote(asked), type(""));
  const enter = () => (picked < found.length ? open(found[picked]!) : start());
  useEffect(() => {
    if (enters && !searching) (setEnters(false), enter());
  }, [enters, searching]); // eslint-disable-line react-hooks/exhaustive-deps
  const keys = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" && words) return (event.preventDefault(), type(""));
    if (event.key === "Enter") {
      event.preventDefault();
      if (!asked || event.metaKey || event.ctrlKey) return start();
      return searching && picked === found.length ? setEnters(true) : enter();
    }
    if (!asked || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
    event.preventDefault();
    setAt(Math.min(found.length, Math.max(0, picked + (event.key === "ArrowDown" ? 1 : -1))));
  };
  const entry = (row: NoteRow, props: { big?: boolean; picked?: boolean } = {}) => <Entry key={row.id} row={row} project={projectOf.get(row.project)} time={noteTime(row.at, now)} {...props} />;
  const picks = project ? projectOf.get(project) : undefined;
  const none = rows?.length === 0 && !error;
  const failed = (asked && answer.error) || error;
  // Hundreds of rows come after the typed letter, never before it.
  const list = useDeferredValue(
    asked ? (
      <div className="mt-1 flex flex-col">
        {found.map((row, index) => entry(row, { picked: index === picked }))}
        <button type="button" onClick={start} className={cx(LINE, "flex h-10 cursor-pointer items-center gap-3 px-3 text-start text-base focus-visible:focus-ring", picked === found.length && "bg-fill-faint")}>
          <span className="-ms-0.5 flex size-5 shrink-0 items-center justify-center text-muted-foreground">
            <Plus className="size-icon-md" />
          </span>
          <span className="truncate">New note “{asked}”</span>
        </button>
      </div>
    ) : (
      shown.map((group, index) => {
        const big = group.label === "Today";
        return (
          <section key={group.label} aria-label={group.label} className={index === 0 ? undefined : "mt-8"}>
            {index > 0 && <Label>{group.label}</Label>}
            {group.notes.map((row, i) => (
              <Fragment key={row.id}>
                {big && i > 0 && <hr className="my-1 h-px border-0 bg-divider" />}
                {entry(row, { big })}
              </Fragment>
            ))}
          </section>
        );
      })
    ),
  );
  return (
    <div className="@container/notes min-h-0 min-w-0 flex-1 overflow-y-auto">
      <div className="flex min-h-full flex-col px-16 pt-14 pb-16 motion-safe:animate-fade-in @max-settings/notes:px-10 @max-card-one-row/notes:px-8 @max-card-one-row/notes:pt-8">
        <div className="flex items-start gap-16 @max-settings/notes:gap-6">
          <div className="min-w-0 flex-1">
            <p className="text-base text-muted-foreground">{new Date(now).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" }).replace(",", "")}</p>
            <div className="relative mt-2 text-hero font-semibold tracking-tight @max-card-one-row/notes:text-2xl">
              {!words && (
                <>
                  <span aria-hidden className="absolute inset-y-1 -start-2.5 w-0.75 rounded-capsule bg-group-yellow motion-safe:animate-pulse" />
                  <p aria-hidden className="pointer-events-none absolute inset-0 truncate">
                    Find a note. <span className="text-muted-foreground">Or start one.</span>
                  </p>
                </>
              )}
              <input ref={field} aria-label="Find a note or start one" value={words} onChange={(event) => type(event.target.value)} onKeyDown={keys} className={cx("block w-full bg-transparent outline-none", words ? "caret-group-yellow" : "caret-transparent")} />
            </div>
          </div>
          <Button size="sm" variant="outline" onClick={start}>
            <Plus />
            {NOTE_WORDS.new}
          </Button>
        </div>
        {!daemon && <p role="status" className="mt-4 text-label text-muted-foreground">Reconnecting…</p>}
        {failed && <ErrorLine className="mt-4" size="sm" wrap error={failed} actions={<Button size="sm" variant="ghost" onClick={() => readNotes(ids)}>Try again</Button>} />}
        {none && !asked && project === null ? (
          <Starters />
        ) : (
          <>
            <div className="mt-9 flex items-center">
              <Label className="flex-1">
                <span aria-live="polite">{asked ? (searching && found.length === 0 ? "Searching…" : notesOf(found.length)) : shown[0]?.label}</span>
              </Label>
              <div className={META}>
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger render={<Button variant="ghost" size="sm" className="-ms-2.5 max-w-full min-w-0 text-muted-foreground" />}>
                    {project !== null && <ProjectBadge {...picks} name={picks?.name ?? null} />}
                    <span className="min-w-0 truncate">{project === null ? NOTE_WORDS.all : (picks?.name ?? NO_PROJECT)}</span>
                    <ChevronDown />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" aria-label="Show notes of">
                    <ProjectItems all project={project} onPick={(to) => shownProject.set(to)} />
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
            {list}
            {none && !asked && <p className="text-base text-muted-foreground">{picks ? `No notes in ${picks.name} yet.` : "No notes without a project yet."}</p>}
            {rows === null && !asked && !error && (
              <div aria-label="Loading notes" className="mt-4 flex flex-col gap-6">
                <Skeleton className="h-14 w-full" />
                <Skeleton className="h-14 w-full" />
                <Skeleton className="h-14 w-3/4" />
              </div>
            )}
            {!asked && hidden > 0 && (
              <Button onClick={() => setShowsOlder(true)} variant="ghost" size="sm" className="mt-4 -ms-2.5 self-start text-muted-foreground">
                {hidden === 1 ? "Show 1 older note" : `Show ${hidden} older notes`}
                <ChevronDown />
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
