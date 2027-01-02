import { Activity, Fragment, memo, type ReactNode, use, useEffect, useLayoutEffect, useRef, useState } from "react";

import { useNow } from "../accounts/api";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { Dialog, DialogContent } from "../components/dialog";
import { Input } from "../components/input";
import { Segmented } from "../components/segmented";
import { Skeleton } from "../components/skeleton";
import { Switch } from "../components/switch";
import { useOnline } from "../daemon";
import { ChevronRight, ChevronRightAlt, MagnifyingGlassSearch } from "../icons";
import { SidebarError } from "../icons/sidebar";
import { useProjects } from "../projects/projects";
import { RowsHere } from "../session/thread";
import { useArchiveSplit } from "../sessions/archive";
import { DeleteForm } from "../sessions/archived";
import { PAGES } from "../shell/tab-kinds";
import { useShown } from "../sidebar/actions";
import { openChat } from "../sidebar/live-parts";
import type { SessionRow } from "../sidebar/words";
import { briefHeading, briefOf, lastDay, nextWords, runTitle, SCHEDULE_STARTERS, SCHEDULE_WORDS as W, scheduleName, takes, textOf, withText } from "../../../shared/scheduled";
import type { Schedule } from "../../../shared/schedules";
import { Asked, Story } from "./cards";
import { ComingUp, Details, Failed, NewButton } from "./coming";
import { Editor } from "./editor";
import { MenuArea, MenuButton, ScheduleItems } from "./menus";
import { litSchedule, newSchedule, openRun, scheduleDraft, schedulePlace } from "./route";
import { Badge, type Brief, Spin, useBriefs, useFirstRun } from "./state";
import { archiveSchedule, dismissFailed, rereadScheduled, setScheduleOn, useScheduled } from "./store";
import { useChats } from "./tree";

type Show = "all" | "new" | "paused";
/** The cards drawn at first, so a week away stays a page and not a hundred. */
const CARDS = 10;
const LIT_FOR = 2500;
const ROW = "flex cursor-pointer items-center gap-3 rounded-surface px-3 py-2 text-base";
const NAME = "w-48 shrink-0 cursor-pointer truncate rounded-control text-start font-medium focus-visible:focus-ring @max-card-one-row/brief:w-32";
const FOLD = "flex cursor-pointer items-center rounded-control text-label hover:text-foreground focus-visible:focus-ring";

const onNew = () => newSchedule();
/** A row's start: its arrow, or as much room, so names line up under their project's. */
const START = "-my-0.75 -ms-0.75 -me-1.75";
const NO_ARROW = <span className="-me-1 w-4 shrink-0" />;
/** The newest run whose chat is still there. */
const lastOf = (brief: Brief) => brief.ran.find((each) => each.row);
const titleOf = (row: SessionRow) => row.title || "New chat";

/** The schedule being written in Scheduled's place, if one is; `fresh`: a new one, not saved yet. */
export function useWriting(): { writing: Schedule | undefined; fresh: boolean } {
  const { item } = schedulePlace.use();
  const draft = scheduleDraft.use();
  const { schedules } = useScheduled();
  const fresh = item === draft.id;
  return { writing: fresh ? draft : item === undefined ? undefined : schedules?.find((each) => each.id === item), fresh };
}

/** Scheduled: what ran, what waits for you and every schedule, with what comes next beside it; a schedule is written in its place. */
export function ScheduledPage() {
  const online = useOnline();
  useEffect(() => {
    if (online) rereadScheduled();
  }, [online]);
  const now = useNow();
  const briefs = useBriefs();
  const { writing, fresh } = useWriting();
  const lit = litSchedule.use();
  useEffect(() => {
    if (!lit) return;
    const timer = setTimeout(() => litSchedule.set(null), LIT_FOR);
    return () => clearTimeout(timer);
  }, [lit]);
  const [details, setDetails] = useState<string | null>(null);
  const first = useFirstRun(fresh && takes.when(writing!.when) ? JSON.stringify(writing!.when) : null);
  const opened = writing ? undefined : briefs?.find((each) => each.each.id === details);
  // The brief comes back where it was left.
  const page = useRef<HTMLDivElement>(null);
  const top = useRef(0);
  const was = useRef(writing?.id);
  useLayoutEffect(() => {
    // Only as one opens or closes, not as the page itself comes back.
    if (was.current === writing?.id) return;
    was.current = writing?.id;
    page.current!.scrollTop = writing ? 0 : top.current;
  }, [writing?.id]);
  const live = briefs?.filter(({ each }) => !each.archived) ?? [];
  return (
    <div ref={page} onScroll={() => !writing && (top.current = page.current!.scrollTop)} className="@container/brief min-h-0 flex-1 scroll-gutter overflow-y-auto">
      <div className={cx("flex min-h-full gap-16 px-16 pt-14 @max-settings/brief:flex-col @max-settings/brief:gap-10 @max-card-one-row/brief:px-6", fresh ? "pb-3" : "pb-16")}>
        <Activity mode={writing ? "hidden" : "visible"}>
          <List briefs={briefs} now={now} lit={lit} onDetails={setDetails} />
        </Activity>
        {writing && <Editor key={writing.id} saved={writing} fresh={fresh} next={fresh ? first : writing.next} brief={briefs?.find((each) => each.each.id === writing.id)} />}
        {(live.length > 0 || writing) && (
          <aside className={cx("sticky top-14 w-72 shrink-0 self-start @max-settings/brief:static @max-settings/brief:w-full", opened && "@max-settings/brief:order-first", fresh && "@max-settings/brief:hidden")}>
            {opened ? <Details key={opened.each.id} brief={opened} now={now} onClose={() => setDetails(null)} /> : <ComingUp briefs={live} writing={writing ? { each: writing, at: fresh ? first : writing.on && !writing.archived ? writing.next : null } : null} lit={lit} now={now} onNew={onNew} onOpen={(id) => (schedulePlace.set({}), setDetails(id))} />}
          </aside>
        )}
      </div>
    </div>
  );
}

function List({ briefs, now, lit, onDetails }: { briefs: Brief[] | null; now: number; lit: string | null; onDetails: (id: string) => void }) {
  const { error, failed } = useScheduled();
  const online = useOnline();
  const projects = useProjects();
  const draft = scheduleDraft.use();
  const [show, setShow] = useState<Show>("all");
  const [query, setQuery] = useState("");
  const [folded, setFolded] = useState<string[]>([]);
  const [all, setAll] = useState(false);
  const [old, setOld] = useState(false);
  const [deleting, setDeleting] = useState<SessionRow[] | null>(null);
  const words = query.trim().toLowerCase();
  const nameOf = (project: string) => projects?.find((each) => each.id === project)?.name ?? "";
  const has = (...given: string[]) => given.join(" ").toLowerCase().includes(words);
  const found = ({ each, name, project, ran }: Brief) => !words || has(name, textOf(each.start), nameOf(project), runTitle(each, ran[0]));

  const live = briefs?.filter(({ each }) => !each.archived) ?? [];
  const news = live.filter(({ news }) => news && news.kind !== "working");
  const asked = news.filter(({ news }) => news!.kind === "needs");
  const cards = news.filter((brief) => found(brief) && (show !== "paused" || !brief.each.on));
  const needs = cards.filter(({ news }) => news!.kind === "needs").sort((a, b) => a.news!.ran.at - b.news!.ran.at);
  const ended = cards.filter(({ news }) => news!.kind === "new").sort((a, b) => b.news!.ran.at - a.news!.ran.at);
  const broke = (brief: Brief) => Number(brief.news!.ran.end === "failed");
  const stories = (all ? ended : ended.slice(0, CARDS)).sort((a, b) => broke(b) - broke(a) || a.news!.ran.at - b.news!.ran.at);
  const quiet = show === "new" ? [] : live.filter((brief) => !news.includes(brief) && found(brief) && (show === "all" || !brief.each.on)).sort((a, b) => Number(b.each.on) - Number(a.each.on) || a.name.localeCompare(b.name));
  const groups = Object.entries(Object.groupBy(quiet, (brief) => (nameOf(brief.project) ? brief.project : ""))).sort(([a], [b]) => Number(!a) - Number(!b) || nameOf(a).localeCompare(nameOf(b)));
  const away = show === "all" ? (briefs?.filter((brief) => brief.each.archived && found(brief)) ?? []) : [];

  const setups = useArchiveSplit(useShown(use(RowsHere))).live?.filter((row) => row.scheduling && !row.worker && has(titleOf(row))).sort((a, b) => b.sent - a.sent) ?? [];
  const written = (textOf(draft.start).trim() || draft.name) && has(scheduleName(draft));
  const starting = show === "all" && (setups.length > 0 || written);
  const none = briefs?.length === 0;
  const head = briefHeading(live.map((each) => each.ran), asked.length, now);
  return (
    <div className="min-w-0 flex-1">
      <div className="flex min-h-6 items-center justify-between">
        <p className="text-base text-muted-foreground">{new Date(now).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" }).replace(",", "")}</p>
        {!none && <div className="hidden @max-settings/brief:block"><NewButton onNew={onNew} /></div>}
      </div>
      <h1 className="mt-2 mb-7 text-hero font-semibold tracking-tight text-balance @max-card-one-row/brief:text-2xl">
        {briefs === null ? (
          error ? W.title : <Skeleton className="h-11 w-3/5" />
        ) : none ? (
          "Nothing is scheduled yet."
        ) : (
          <>
            {head.ran} <span className="text-muted-foreground">{head.needs}</span>
          </>
        )}
      </h1>
      {failed && <Failed error={W.failed(failed)} action={W.dismiss} onAction={dismissFailed} />}
      {!online && (
        <p role="status" className="mb-4 text-label text-muted-foreground">
          {W.offline}
        </p>
      )}
      {briefs === null &&
        (error ? (
          <Failed error={`${W.loadFailed} ${error}`} action={W.retry} onAction={rereadScheduled} />
        ) : (
          <div role="status" aria-label="Loading schedules" className="flex flex-col gap-3">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-3/4" />
          </div>
        ))}
      {none ? <Starters /> : briefs && <Tools show={show} onShow={setShow} counts={{ all: live.length, new: news.length, paused: live.filter(({ each }) => !each.on).length }} query={query} onQuery={setQuery} />}
      {needs.map((brief) => (
        <Asked key={brief.each.id} brief={brief} ran={brief.news!.ran} now={now} />
      ))}
      {stories.map((brief, at) => (
        <Fragment key={brief.each.id}>
          {at > 0 && <div className="my-1 h-px bg-divider" />}
          <Story brief={brief} ran={brief.news!.ran} now={now} />
        </Fragment>
      ))}
      {!all && ended.length > CARDS && (
        <button type="button" onClick={() => setAll(true)} className={cx(FOLD, "mt-2 h-8 text-muted-foreground")}>
          Show {ended.length - CARDS} more
        </button>
      )}
      <div className={cards.length ? "mt-8" : "mt-2"}>
        {starting && (
          <section className="mb-8">
            <h3 className="text-label text-muted-foreground">{W.settingUp}</h3>
            <ul className="-mx-3 mt-1.5 flex flex-col">
              {written && <SetupRow name={scheduleName(draft)} line={W.notSaved} onOpen={() => schedulePlace.set({ item: draft.id })} />}
              {setups.map((row) => (
                <SetupRow key={row.id} name={titleOf(row)} line={row.mark === "needs" ? W.waiting : row.mark === "working" ? W.setupWorking : W.notSaved} onOpen={() => openChat(row.id)} onDelete={() => setDeleting([row])} />
              ))}
            </ul>
          </section>
        )}
        {groups.map(([project, its]) => (
          <Group key={project} project={project} name={nameOf(project) || W.noProject} count={its!.length} folded={!words && folded.includes(project)} onFold={() => setFolded(folded.includes(project) ? folded.filter((each) => each !== project) : [...folded, project])}>
            {its!.map((brief) => (
              <QuietRow key={brief.each.id} brief={brief} lit={lit === brief.each.id} now={now} onDetails={onDetails} />
            ))}
          </Group>
        ))}
      </div>
      {away.length > 0 && (
        <>
          <button type="button" aria-expanded={old || Boolean(words)} onClick={() => setOld(!old)} className={cx(FOLD, "mt-6 h-8 gap-1 text-faint-foreground")}>
            {away.length} archived
            <ChevronRightAlt className={cx("size-icon-xs", (old || words) && "rotate-90")} />
          </button>
          {(old || words) && (
            <ul className="-mx-3 flex flex-col">
              {away.map((brief) => (
                <ArchivedRow key={brief.each.id} brief={brief} now={now} onDetails={onDetails} />
              ))}
            </ul>
          )}
        </>
      )}
      {briefs && !none && cards.length + quiet.length + away.length === 0 && !starting && <p className="text-base text-muted-foreground">{words ? W.noMatch : show === "new" ? W.noFresh : show === "paused" ? W.noPaused : "Every schedule is archived."}</p>}
      <Dialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent showCloseButton={false}>{deleting && <DeleteForm rows={deleting} onClose={() => setDeleting(null)} />}</DialogContent>
      </Dialog>
    </div>
  );
}

/** With none yet: what one could do, each begun with a click. */
function Starters() {
  const start = ({ prompt, when }: (typeof SCHEDULE_STARTERS)[number]) => {
    newSchedule();
    const draft = scheduleDraft.get();
    if (!textOf(draft.start).trim()) scheduleDraft.set({ ...draft, start: withText(draft.start, prompt), ...(when && { when }) });
  };
  return (
    <>
      <p className="mb-4 max-w-reading text-base text-muted-foreground">An agent can do a task by itself, as often as you like. What it finds is here when you come back.</p>
      <ul aria-label="Examples" className="-mx-3 mb-6 flex flex-col">
        {SCHEDULE_STARTERS.map((each) => (
          <li key={each.name}>
            <button type="button" onClick={() => start(each)} className={cx(ROW, "w-full text-start hover:bg-fill-faint focus-visible:focus-ring")}>
              <PAGES.scheduled.icon aria-hidden className={cx("size-icon-md shrink-0", PAGES.scheduled.ink)} />
              <span className="shrink-0 font-medium">{each.name}</span>
              <span className="min-w-0 truncate text-label text-muted-foreground">{each.line}</span>
            </button>
          </li>
        ))}
      </ul>
      <NewButton onNew={onNew} />
    </>
  );
}

/** Over the list: how many there are, which of them show, and a search through them. */
function Tools({ show, onShow, counts, query, onQuery }: { show: Show; onShow: (show: Show) => void; counts: Record<Show, number>; query: string; onQuery: (query: string) => void }) {
  const label = (words: string, count: number) => (
    <>
      {words}
      <span className="ms-1.5 text-faint-foreground tabular-nums">{count}</span>
    </>
  );
  return (
    <div className="mb-6 flex flex-wrap items-center gap-x-4 gap-y-3">
      <Segmented
        label="Show"
        value={show}
        onChange={onShow}
        options={[
          { value: "all", label: label(W.all, counts.all) },
          { value: "new", label: label(W.fresh, counts.new) },
          { value: "paused", label: label(W.paused, counts.paused) },
        ]}
      />
      <div className="relative ms-auto w-56 shrink-0 @max-card-one-row/brief:w-full">
        <MagnifyingGlassSearch aria-hidden className="pointer-events-none absolute inset-y-0 start-2.5 my-auto size-icon-md text-muted-foreground" />
        <Input type="search" aria-label="Search schedules" placeholder={W.search} value={query} onChange={(event) => onQuery(event.target.value)} onKeyDown={(event) => event.key === "Escape" && query && (event.preventDefault(), event.stopPropagation(), onQuery(""))} className="ps-8!" />
      </div>
    </div>
  );
}

/** A project's schedules under its name, which folds them. */
const Group = ({ project, name, count, folded, onFold, children }: { project: string; name: string; count: number; folded: boolean; onFold: () => void; children: ReactNode }) => (
  <section className="mt-8 first:mt-0">
    <h3>
      <button type="button" aria-expanded={!folded} onClick={onFold} className={cx(FOLD, "gap-2 text-muted-foreground")}>
        <Badge project={project} />
        {name}
        <span className="text-faint-foreground tabular-nums">{count}</span>
        <ChevronRightAlt className={cx("size-icon-xs text-faint-foreground", !folded && "rotate-90")} />
      </button>
    </h3>
    {!folded && <ul className="-mx-3 mt-1.5 flex flex-col">{children}</ul>}
  </section>
);

/** How its last run went, and when. */
function Last({ brief, now }: { brief: Brief; now: number }) {
  const last = brief.ran[0];
  if (!last) return <span className="truncate">{W.noRuns}</span>;
  if (last.end === "working")
    return (
      <>
        <Spin />
        <span className="truncate">{briefOf(last)}</span>
      </>
    );
  return (
    <>
      {last.end === "failed" && <SidebarError role="img" aria-label="Failed" className="size-icon-md shrink-0 rotate-180 text-destructive" />}
      <span className="truncate">
        {briefOf(last)}, {lastDay(last.at, now)}
      </span>
    </>
  );
}

/** A schedule with nothing new: a card folded to one line. It opens its last run, as a card does. */
const QuietRow = memo(function QuietRow({ brief, lit, now, onDetails }: { brief: Brief; /** Just made or changed. */ lit: boolean; now: number; onDetails: (id: string) => void }) {
  const { each, name } = brief;
  const last = lastOf(brief);
  const chats = useChats(brief, now);
  return (
    <>
      <MenuArea
        items={<ScheduleItems brief={brief} />}
        render={<li onClick={() => (last ? openRun(last.row!.id) : onDetails(each.id))} className={cx(ROW, "hover:bg-fill-faint has-data-popup-open:bg-fill-faint", lit && "bg-fill")} />}
      >
        {chats?.arrow(START) ?? NO_ARROW}
        <button type="button" title={name} className={cx(NAME, !each.on && "text-muted-foreground")}>
          {name}
        </button>
        <span className="flex min-w-0 flex-1 items-center gap-2 text-label text-muted-foreground tabular-nums">
          <Last brief={brief} now={now} />
        </span>
        {each.on ? (
          <span className="shrink-0 text-label text-muted-foreground tabular-nums @max-card-one-row/brief:hidden">{each.next ? nextWords(each.next, now) : W.noNext}</span>
        ) : (
          <span onClick={(event) => event.stopPropagation()} className="flex">
            <Switch aria-label={`${name} on`} checked={false} onCheckedChange={() => setScheduleOn(each.id, true)} />
          </span>
        )}
        <span className="flex shrink-0 items-center gap-1 text-faint-foreground">
          <MenuButton name={name}>
            <ScheduleItems brief={brief} />
          </MenuButton>
          <ChevronRight className="size-icon-md" />
        </span>
      </MenuArea>
      {chats?.tree && <li>{chats.tree}</li>}
    </>
  );
});

/** One put away: it never runs, and comes back as it was. */
function ArchivedRow({ brief, now, onDetails }: { brief: Brief; now: number; onDetails: (id: string) => void }) {
  const last = lastOf(brief);
  const chats = useChats(brief, now);
  return (
    <>
      <MenuArea items={<ScheduleItems brief={brief} />} render={<li onClick={() => (last ? openRun(last.row!.id) : onDetails(brief.each.id))} className={cx(ROW, "text-muted-foreground hover:bg-fill-faint has-data-popup-open:bg-fill-faint")} />}>
        {chats?.arrow(START) ?? NO_ARROW}
        <button type="button" title={brief.name} className={NAME}>
          {brief.name}
        </button>
        <span className="flex min-w-0 flex-1 items-center gap-2 text-label tabular-nums">
          <Last brief={brief} now={now} />
        </span>
        <Button size="xs" variant="ghost" onClick={(event) => (event.stopPropagation(), archiveSchedule(brief.each.id, false))}>
          Restore
        </Button>
        <MenuButton name={brief.name}>
          <ScheduleItems brief={brief} />
        </MenuButton>
      </MenuArea>
      {chats?.tree && <li>{chats.tree}</li>}
    </>
  );
}

/** One not saved yet: written here, or by the chat that sets it up. */
const SetupRow = ({ name, line, onOpen, onDelete }: { name: string; line: string; onOpen: () => void; onDelete?: () => void }) => (
  <li onClick={onOpen} className={cx(ROW, "hover:bg-fill-faint")}>
    {NO_ARROW}
    <button type="button" title={name} className={NAME}>
      {name}
    </button>
    <span className="min-w-0 flex-1 truncate text-label text-muted-foreground">{line}</span>
    {onDelete && (
      <Button size="xs" variant="ghost" onClick={(event) => (event.stopPropagation(), onDelete())}>
        {W.delete}
      </Button>
    )}
    <ChevronRight className="size-icon-md shrink-0 text-faint-foreground" />
  </li>
);
