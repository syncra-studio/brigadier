import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "../components/menu";
import { NavRow } from "../components/nav";
import { useNow } from "../accounts/api";
import { showToast } from "../components/toast";
import { type Row, useDaemon } from "../daemon";
import { ExternalLink, EyeOff, Folder as FolderIcon, FolderOpen, HandRaised, PauseCircle, PlayCircle, PullRequestOpen } from "../icons";
import { Clock } from "../icons/source";
import { StateIcon } from "../landing/pr-parts";
import { errorText, store } from "../onboarding/api";
import { openPrPage, pastedRef, prPageHash, type PrRow } from "../pull-requests/route";
import { fetchScopes, type Scopes, useSections } from "../pull-requests/sections";
import { openScheduled } from "../scheduled/route";
import { runSchedule, setScheduleOn, useScheduled, useWaitingRuns } from "../scheduled/store";
import { setSetting, useSettings } from "../settings/api";
import { placeOf } from "./drop";
import { ALL } from "./here";
import { countIn, fit, fold, glideSoon, settle } from "./motion";
import { stepIn } from "./row";
import { newFolder, useSpaces } from "./spaces";
import type { SessionRow } from "./words";
import { atWords, flagValue, runTime, runWords, SCHEDULE_WORDS, soonWords, whenWords } from "../../../shared/scheduled";
import type { Schedule } from "../../../shared/schedules";
import type { Pr } from "../../../shared/rows";
import type { Folder, Live } from "../../../shared/spaces";

/*
 * Live folders fill themselves, and nothing else goes in: a schedule's runs, which Rust puts in as each starts, or a
 * space's pull requests waiting on you, the Pull requests page's search narrowed to the space's projects' repositories.
 * SessionPullsFolder is no kept folder: it shows by itself while the list's chats have open pull requests.
 */

/**
 * What's in a folder, folding out from under it and back, or a whole folder coming and going: closed, only `rest` shows
 * (the open chat, `id`). `under`: a hair below the folder's row, as a list's rows are.
 */
export function Drawer({ open, rest, under = false, children }: { open: boolean; rest?: { id: string; list: ReactNode }; under?: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const was = useRef(open);
  const tall = useRef<number | null>(null);
  // What was in it stays drawn while it closes.
  const last = useRef(children);
  if (open) last.current = children;
  const [shut, setShut] = useState(!open);
  if (open && shut) setShut(false);
  useLayoutEffect(() => {
    if (was.current !== open) fold(box.current!, (was.current = open), rest?.id ?? null, () => setShut(true));
    else if (shut) settle(box.current!);
    else if (open && tall.current !== null) fit(box.current!, tall.current);
    // One with folders in it leaves their rows to them.
    tall.current = open && !box.current!.querySelector("[data-drawer]") ? (box.current!.firstElementChild as HTMLElement).offsetHeight : null;
    glideSoon();
  });
  useLayoutEffect(() => {
    const el = box.current!;
    return () => settle(el);
  }, []);
  const shown = shut ? rest?.list : last.current;
  return (
    <div ref={box} data-drawer inert={!open && !shut} className="shrink-0">
      <div className={cx(under && Boolean(shown) && "pt-px")}>{shown}</div>
    </div>
  );
}

/** A folder's count, dropping into place as it changes. */
export function Count({ children }: { children: number }) {
  const at = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => countIn(at.current!), [children]);
  return (
    <span ref={at} className="shrink-0 text-2xs text-faint-foreground tabular-nums">
      {children}
    </span>
  );
}

/** Both of a live folder's shapes, one over the other: it eases from closed to open. */
const SHAPE = "col-start-1 row-start-1 transition-all duration-200 motion-reduce:transition-none";

/** A live folder's icon: the folder with its corner cut away for a small mark of what fills it. */
export function LiveIcon({ live, open }: { live: Pick<Live, "kind">; open: boolean }) {
  const Mark = live.kind === "runs" ? Clock : PullRequestOpen;
  return (
    <span className="relative flex shrink-0 text-muted-foreground">
      <span className="live-cut grid">
        <FolderIcon className={cx(SHAPE, open && "scale-90 opacity-0")} />
        <FolderOpen className={cx(SHAPE, !open && "scale-90 opacity-0")} />
      </span>
      <span className="absolute -end-0.5 -bottom-0.5 flex">
        <Mark className="size-2.5" />
      </span>
    </span>
  );
}

/** Where a run should be and no chat started, or none waiting: a quiet line, a step in as the folder's rows are. */
function QuietLine({ id, depth, title, children }: { id: string; depth: number; title?: string; children: string }) {
  return (
    <li {...stepIn(depth)} data-flip={`q:${id}`} title={title} className="flex min-h-nav-row items-center pe-2 text-xs text-faint-foreground">
      <span className="truncate">{children}</span>
    </li>
  );
}

/** A pull request waiting on you: its state mark, title and number; a click opens it as the Pull requests page does. */
function PullRow({ pull, depth }: { pull: PrRow; depth: number }) {
  return (
    <li data-flip={`p:${pull.ref}`}>
      <NavRow {...stepIn(depth)} onClick={() => openPrPage(pull)}>
        <StateIcon state={pull.state === "open" && pull.draft ? "draft" : pull.state} />
        <span className="min-w-0 flex-1 truncate">{pull.title}</span>
        <span className="shrink-0 text-xs text-faint-foreground tabular-nums">#{pull.number}</span>
      </NavRow>
    </li>
  );
}

function OpenPullsItem() {
  return (
    <DropdownMenuItem onClick={() => void (window.location.hash = prPageHash())}>
      <ExternalLink />
      Open Pull requests
    </DropdownMenuItem>
  );
}

type WithPrs = SessionRow & Pick<Row, "prs">;

/** The open pull requests of `rows`' chats, each once as its newest read has it, the last changed first. */
function openPulls(rows: WithPrs[]): PrRow[] {
  const newest = new Map<string, Pr & { ref: string; url: string }>();
  for (const pr of rows.flatMap((row) => row.prs?.prs ?? [])) {
    const ref = pr.url && pastedRef(pr.url);
    if (!ref) continue;
    const key = ref.toLowerCase();
    if ((pr.updatedAtMs ?? 0) >= (newest.get(key)?.updatedAtMs ?? 0)) newest.set(key, { ...pr, ref, url: pr.url! });
  }
  return [...newest.values()]
    .filter((each) => each.state === "open")
    .sort((a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0))
    .map(({ ref, number, title, url, state, draft }) => ({ ref, number, title, url, state, draft }));
}

const PULLS_FOLDED = "sidebar.pullsFolded";
/** The spaces (the Inbox too) whose own Pull requests folder is closed; open till then. */
const pullsFolded = store<string[]>(JSON.parse(localStorage.getItem(PULLS_FOLDED) ?? "[]") as string[]);

/** The folder of a list's open pull requests, there by itself while it has any: not where the space keeps a Pull requests folder, nor with the setting off. */
export function SessionPullsFolder({ space, rows }: { space: string; rows: WithPrs[] }) {
  const on = useSettings().value?.live_pr_folders;
  const { folders } = useSpaces();
  const closed = pullsFolded.use();
  const pulls = on && !folders.some((each) => each.live?.kind === "pulls" && each.space === space) ? openPulls(rows) : [];
  const open = !closed.includes(space);
  const toggle = () => {
    const next = open ? [...closed, space] : closed.filter((each) => each !== space);
    localStorage.setItem(PULLS_FOLDED, JSON.stringify(next));
    pullsFolded.set(next);
  };
  return (
    <Drawer open={pulls.length > 0}>
      <section className="flex flex-col pb-2">
        <ContextMenu>
          <ContextMenuTrigger render={<div data-flip="pulls" className="group/row" />}>
            <NavRow aria-expanded={open} onClick={toggle}>
              <LiveIcon live={{ kind: "pulls" }} open={open} />
              <span className="min-w-0 flex-1 truncate">Pull requests</span>
              <span className="me-0.5 flex shrink-0">
                <Count>{pulls.length}</Count>
              </span>
            </NavRow>
          </ContextMenuTrigger>
          <ContextMenuContent>
            <OpenPullsItem />
            <DropdownMenuItem onClick={() => setSetting("live_pr_folders", false).catch((cause: unknown) => showToast(errorText(cause), { tone: "error" }))}>
              <EyeOff />
              Hide auto PR folders
            </DropdownMenuItem>
          </ContextMenuContent>
        </ContextMenu>
        <Drawer open={open} under>
          <ul className="flex flex-col gap-px">{pulls.map((each) => <PullRow key={each.ref} pull={each} depth={1} />)}</ul>
        </Drawer>
      </section>
    </Drawer>
  );
}

/** The space's open pull requests whose review waits on you or your team, in its projects' repositories; null till read. */
function usePulls(space: string, on: boolean): PrRow[] | null {
  const { daemon, projects } = useDaemon();
  const { ofProject } = useSpaces();
  const [scopes, setScopes] = useState<Scopes | null>(null);
  const here = new Set(projects?.filter((each) => ofProject(each) === space).map((each) => each.id));
  // Read again on reconnect and as projects come; one the last read missed asks past the cache.
  const fresh = !!scopes && [...here].some((id) => !scopes.projects.some((each) => each.id === id));
  const ids = [...here].join(" ");
  useEffect(() => void (on && daemon && fetchScopes(fresh).then((next) => next && setScopes(next))), [on, daemon, ids]);
  const repos = scopes?.projects.filter((each) => here.has(each.id)).flatMap((each) => each.repos) ?? [];
  const queries = on && repos.length ? [["is:open review-requested:@me", ...repos.map((repo) => `repo:${repo}`)].join(" ")] : [];
  const { read } = useSections(queries);
  if (!on || !scopes) return null;
  return queries.length ? (read?.found[queries[0]!]?.prs ?? null) : [];
}

/** "Next run tomorrow at 09:00 · Weekdays", or "Paused · Weekdays". */
const nextWords = (schedule: Schedule) => {
  const when = whenWords(schedule.when).replace(/ at [^,]*$/, "");
  return `${schedule.on && schedule.next ? `Next run ${atWords(schedule.next)}` : "Paused"} · ${when}`;
};

/**
 * What a live folder shows (null for one that isn't): its `count`, the `tip` on resting, the `items` open, newest first,
 * and its menu's own `items` before Rename. `row` draws a chat `depth` steps in.
 */
export function useLive(folder: Folder, rows: SessionRow[], row: (each: SessionRow, badged: boolean, indent?: number) => ReactNode, depth: number) {
  const live = folder.live;
  const { schedules } = useScheduled();
  const pulls = usePulls(folder.space, live?.kind === "pulls");
  if (!live) return null;
  if (live.kind === "pulls") {
    const items = pulls?.length ? pulls.map((each) => <PullRow key={each.ref} pull={each} depth={depth} />) : pulls && <QuietLine id={folder.id} depth={depth}>No pull requests waiting</QuietLine>;
    return { count: pulls?.length ?? 0, tip: undefined, items, menu: <OpenPullsItem />, gone: "No pull request is closed." };
  }
  const schedule = schedules?.find((each) => each.id === live.schedule);
  // Runs that started no chat, as quiet lines among the chats, short ("Skipped") with the reason on resting; a late
  // one's chat says enough.
  const lines = (schedule?.runs ?? []).flatMap((run) => {
    const words = run.session ? null : runWords(run);
    return words ? [{ at: run.due, node: <QuietLine key={run.due} id={`${live.schedule}:${run.due}`} depth={depth} title={words}>{`${runTime(run.due)} · ${words.split(",")[0]}`}</QuietLine> }] : [];
  });
  const items = [...lines, ...rows.map((each) => ({ at: placeOf(each), node: row(each, folder.project === null, depth) }))].sort((a, b) => b.at - a.at).map((each) => each.node);
  const menu = schedule && (
    <>
      <DropdownMenuItem onClick={() => openScheduled(schedule.id)}>
        <Clock />
        Open schedule
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => runSchedule(schedule.id)}>
        <PlayCircle />
        Run now
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => setScheduleOn(schedule.id, !schedule.on)}>
        {schedule.on ? <PauseCircle /> : <PlayCircle />}
        {schedule.on ? "Pause" : "Resume"}
      </DropdownMenuItem>
    </>
  );
  return { count: rows.length, tip: schedule && nextWords(schedule), items, menu, gone: "The schedule stays, and its runs go up a level." };
}

/** On a schedule, a run of it waits for you: the sidebar's raised hand. */
export const WaitsMark = () => (
  <span role="img" aria-label={SCHEDULE_WORDS.waits} title={SCHEDULE_WORDS.waits} className="flex shrink-0">
    <HandRaised className="size-icon-md text-group-yellow" />
  </span>
);

const FOLDED = "scheduled.folded";
/** The slides whose Scheduled folder is closed, by id; open till then. */
const folded = store<string[]>((localStorage.getItem(FOLDED) ?? "").split(" ").filter(Boolean));

/**
 * A slide's schedules, in a folder of its own: a space's are its projects', the Inbox's those in no project; none where
 * there are none. Each says when it runs next, or that a run waits for you; a click opens it with its runs. Read off the
 * schedules, not kept by Rust as the other folders are, so it can't be moved, renamed or left behind.
 */
export function ScheduledFolder({ space }: { space: string }) {
  const { projects } = useDaemon();
  const { ofProject } = useSpaces();
  const { schedules } = useScheduled();
  const waiting = useWaitingRuns();
  const closed = folded.use();
  const now = useNow();
  const here = (projects && schedules?.filter((each) => {
    const project = projects.find((one) => one.id === flagValue(each.start, "--project"));
    return (project ? ofProject(project) : ALL) === space;
  })) ?? [];
  const open = !closed.includes(space);
  const waits = (each: Schedule) => waiting.some((run) => run.schedule === each.id);
  const toggle = () => {
    folded.set(open ? [...closed, space] : closed.filter((each) => each !== space));
    localStorage.setItem(FOLDED, folded.get().join(" "));
  };
  return (
    <Drawer open={here.length > 0}>
      <section aria-label={SCHEDULE_WORDS.title} className="flex flex-col pb-2">
        <NavRow data-flip="scheduled" aria-expanded={open} onClick={toggle}>
          <LiveIcon live={{ kind: "runs" }} open={open} />
          <span className="min-w-0 flex-1 truncate">{SCHEDULE_WORDS.title}</span>
          <Count>{here.length}</Count>
          {!open && here.some(waits) && <WaitsMark />}
        </NavRow>
        <Drawer open={open} under>
          <ul className="flex flex-col gap-px">
            {here.map((each) => (
              <li key={each.id} data-flip={`s:${each.id}`}>
                <NavRow {...stepIn(1)} onClick={() => openScheduled(each.id)}>
                  <span className="min-w-0 flex-1 truncate">{each.name}</span>
                  {waits(each) ? <WaitsMark /> : <span className="shrink-0 text-xs text-faint-foreground">{each.on && each.next ? soonWords(each.next, now) : SCHEDULE_WORDS.paused}</span>}
                </NavRow>
              </li>
            ))}
          </ul>
        </Drawer>
      </section>
    </Drawer>
  );
}

/** A schedule's runs folder, tied to its project (Rust's pick), a loose one's in `space`; Untitled not asked. */
export const keepRuns = (schedule: Schedule, space: string, project: string | null) =>
  newFolder({ space, project, parent: null, place: Date.now() }, [], { name: schedule.name, live: { kind: "runs", schedule: schedule.id } });

/** The space right-click's Live folder: its pull requests, or a schedule's runs, each offered while it has none. */
export function LiveFolderItems({ space }: { space: string }) {
  const { schedules } = useScheduled();
  const { projects } = useDaemon();
  const { folders, ofProject } = useSpaces();
  const kept = (live: Live) => folders.some((each) => each.live?.kind === live.kind && (live.kind === "pulls" ? each.space === space : each.live?.kind === "runs" && each.live.schedule === live.schedule));
  const free = (schedules ?? []).filter((each) => !kept({ kind: "runs", schedule: each.id }));
  const pulls = !kept({ kind: "pulls" });
  if (!pulls && !free.length) return null;
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <FolderIcon />
        Live folder
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        {pulls && (
          <DropdownMenuItem onClick={() => void newFolder({ space, project: null, parent: null, place: Date.now() }, [], { name: "Pull requests", live: { kind: "pulls" } })}>
            <PullRequestOpen />
            Pull requests
          </DropdownMenuItem>
        )}
        {pulls && free.length > 0 && <DropdownMenuSeparator />}
        {free.length > 0 && <DropdownMenuLabel>Schedules</DropdownMenuLabel>}
        {free.map((each) => {
          const project = projects?.find((one) => one.id === flagValue(each.start, "--project"));
          return (
            <DropdownMenuItem key={each.id} onClick={() => void keepRuns(each, project ? ofProject(project) : space, project?.id ?? null)}>
              <Clock />
              {each.name}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
