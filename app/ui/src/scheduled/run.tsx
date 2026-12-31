import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { SessionOfThread } from "../accounts/limit";
import { useNow } from "../accounts/api";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { TooltipIconButton } from "../components/icon-button";
import { DrawBoundary } from "../components/thread/error-state";
import { left, openThread, useOnline, useRow, useThreadStatus } from "../daemon";
import { Archive, ArrowRight, ChevronRightAlt, Pencil, Pin, Trash } from "../icons";
import { ArrivingBubbles, useArriving } from "../peers/live";
import { SessionComposer } from "../session/composer";
import { answeringSource } from "../session/decisions";
import { ThreadDrop } from "../session/files";
import { SentBubbles, useSending } from "../session/sent";
import { ArchivedPage } from "../sessions/archived";
import { CHAT, closeTab, replaceTab, selectTab, type Tab, useTabs, useTabsFromRust } from "../shell/tab-store";
import { TabbedMain } from "../shell/tab-views";
import { useReadTo } from "../sidebar/seen";
import { showRow } from "../thread/place";
import { type Source, Thread, type ThreadHandle } from "../thread/thread";
import { pageAsks } from "../../../shared/app-card";
import { briefOf, runDay, runKey, runTime, SCHEDULE_WORDS as W, timeWords, whenWords } from "../../../shared/scheduled";
import { Failed, RunAndSwitch, useFacts } from "./coming";
import { askDelete } from "./delete";
import { archiveRun, MenuArea, MenuButton, RunItems } from "./menus";
import { olderRun, openRun, openScheduled } from "./route";
import { type Brief, Mark, type Ran, useBriefs } from "./state";
import { dismissFailed, useScheduled } from "./store";

/** The runs its list draws at first. */
const RUNS = 12;
const FOLD = "mt-1 flex h-8 cursor-pointer items-center gap-1 rounded-control text-label text-faint-foreground hover:text-foreground focus-visible:focus-ring";

/** Which of a schedule's runs chat `id` shows: the older one asked for, else its newest. */
const shownIn = (brief: Brief | undefined, id: string, older: { chat: string; turn: string } | null) =>
  (older?.chat === id ? brief?.ran.find((each) => each.run.session === id && each.run.turn === older.turn) : undefined) ?? brief?.ran.find((each) => each.run.session === id);

/** A run in its tab: its chat, with the schedule it came from beside it, and the chat's own tabs, which Scheduled's strip lists. Another run of the list takes its place in the same tab. */
export function RunTab({ owner, tab, active }: { owner: string; tab: Tab; active: boolean }) {
  const id = tab.target ?? "";
  const online = useOnline();
  const briefs = useBriefs();
  const older = olderRun.use();
  const brief = briefs?.find((each) => each.ran.some((ran) => ran.run.session === id));
  const run = shownIn(brief, id, older);
  const row = useRow(id);
  useTabsFromRust(id);
  // The open thread while it's in front, as any chat: its cards, its tabs and its board read that one.
  useLayoutEffect(() => void (active && openThread(id)), [id, active]);
  // Narrow, the schedule takes the chat's place.
  const [beside, setBeside] = useState(false);
  // Behind one of its tabs it stays unread, as any chat.
  const read = useTabs(id).active === CHAT;
  useReadTo(row && id, row?.finished ?? 0, active && read);

  // Deleted while it's open: its schedule's newest run takes its place, else the tab goes.
  const was = useRef<string>(undefined);
  useEffect(() => {
    if (brief) was.current = brief.each.id;
    if (brief || !briefs || !was.current) return;
    const left = briefs.find((each) => each.each.id === was.current)?.ran.find((each) => each.row && !each.row.archived);
    if (left) replaceTab(owner, tab.id, "run", left.row!.id);
    else closeTab(owner, tab.id);
  }, [brief, briefs, owner, tab.id]);

  const next = briefs?.filter((each) => each !== brief && !each.each.archived && each.news && each.news.kind !== "working").sort((a, b) => Number(b.news!.kind === "needs") - Number(a.news!.kind === "needs") || a.news!.ran.at - b.news!.ran.at)[0];
  const open = (to: Ran) => {
    const chat = to.row!.id;
    olderRun.set({ chat, turn: to.run.turn ?? "" });
    setBeside(false);
    // Its chat, not the tab last in front there: this list is beside it.
    selectTab(chat, CHAT);
    if (chat !== id) replaceTab(owner, tab.id, "run", chat);
  };
  return (
    <TabbedMain owner={id} shown={active}>
      <section aria-label={brief ? `${brief.name}${run ? `, ${runTime(run.at)}` : ""}` : W.runs} className="@container/run flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 flex-col px-16 pt-6 motion-safe:animate-fade-in @max-settings/run:px-6 @max-settings/run:pt-3">
          <div className="-mx-3 flex h-8 shrink-0 items-center justify-end gap-1">
            {brief && (
              <div className="me-auto hidden min-w-0 @max-settings/run:flex">
                <Button variant="ghost" size="sm" aria-expanded={beside} className="min-w-0 text-muted-foreground" onClick={() => setBeside(!beside)}>
                  <span className="truncate">{beside ? "Back to the chat" : brief.name}</span>
                  {!beside && <ChevronRightAlt />}
                </Button>
              </div>
            )}
            {next && (
              <Button variant="ghost" size="sm" title={next.name} className="min-w-0 text-muted-foreground" onClick={() => openRun(next.news!.ran.row!.id)}>
                <span className="truncate">Next: {next.name}</span>
                <ArrowRight />
              </Button>
            )}
          </div>
          <div className="mt-6 flex min-h-0 flex-1 gap-16 @max-settings/run:mt-2">
            <div className={cx("-mx-6 flex min-w-0 flex-1 flex-col", beside && "@max-settings/run:hidden")}>
              {row?.archived ? <ArchivedPage row={row} /> : <Chat key={id} id={id} active={active} offline={!online} older={older?.chat === id ? older : null} newest={brief?.ran.find((each) => each.run.session === id)?.run.turn} />}
            </div>
            {brief && (
              <aside aria-label={brief.name} className={cx("hide-scrollbar -mx-3 w-78 shrink-0 overflow-y-auto px-3 pb-6 @max-settings/run:w-auto @max-settings/run:flex-1", !beside && "@max-settings/run:hidden")}>
                <Beside brief={brief} run={run} online={Boolean(online)} onOpen={open} />
              </aside>
            )}
          </div>
        </div>
      </section>
    </TabbedMain>
  );
}

/** The run's chat: the app's own thread and composer. */
function Chat({ id, active, offline, older, newest }: { id: string; active: boolean; offline: boolean; /** The run asked for, by its turn. */ older: { turn: string } | null; newest: string | undefined }) {
  const row = useRow(id);
  const thread = useRef<ThreadHandle>(null);
  // Behind another run it draws its kept rows, and asks nothing of that one's thread.
  const source = useMemo<Source>(() => {
    const get = () => {
      const open = answeringSource.get();
      return open?.id === id ? open : (left.get(id) ?? null);
    };
    return active ? { ...answeringSource, get } : { subscribe: answeringSource.subscribe, get };
  }, [id, active]);
  const shown = useSyncExternalStore(source.subscribe, source.get);
  const status = useThreadStatus();
  const missing = status === `${id}\0missing`;
  const sending = useSending(id);
  const arriving = useArriving(id, source);
  const asking = pageAsks(shown);
  const here = useMemo(() => ({ id, offline, asking }), [id, offline, asking]);
  // An older run comes to view in the chat its runs share; the newest is at its end, where a chat opens and follows.
  const [first] = useState(older);
  const placed = useRef<object>(null);
  useEffect(() => {
    if (!older || !shown || placed.current === older) return;
    const n = older.turn === newest ? undefined : shown.items.find((item) => item.turnId === older.turn)?.n;
    if (older.turn !== newest && n === undefined && shown.before != null) return void source.older?.();
    placed.current = older;
    if (n !== undefined) showRow(id, n);
    else if (older !== first) thread.current?.toBottom();
  }, [older, newest, first, shown, id, source]);
  return (
    <SessionOfThread value={here}>
      <div className={cx("flex min-h-0 min-w-0 flex-1 flex-col", offline && "opacity-disabled")}>
        <DrawBoundary key={`thread:${id}`} summary="This conversation couldn’t be shown" className="mx-auto min-h-0 w-full max-w-reading flex-1 px-6 pt-8">
          <ThreadDrop owner={id}>
            {/* A load error's notice and Retry are on the composer's rail. */}
            {missing ? (
              <ErrorLine size="sm" error={W.chatGone} className="p-6" />
            ) : status === `${id}\0error` ? null : (
              <Thread
                key={id}
                id={id}
                ref={thread}
                source={source}
                footer={
                  (sending || arriving.length > 0) && (
                    <>
                      <SentBubbles id={id} source={source} />
                      <ArrivingBubbles list={arriving} />
                    </>
                  )
                }
              />
            )}
          </ThreadDrop>
        </DrawBoundary>
        {!missing && <SessionComposer key={id} id={id} row={row} offline={offline} source={source} isolated onSent={(cid) => thread.current?.sent(cid)} />}
      </div>
    </SessionOfThread>
  );
}

/** The schedule a run came from: its switch, its other runs and what each is made with. */
function Beside({ brief, run, online, onOpen }: { brief: Brief; run: Ran | undefined; online: boolean; onOpen: (ran: Ran) => void }) {
  const { each, name, ran, busy } = brief;
  const now = useNow();
  const facts = useFacts(each);
  const { failed } = useScheduled();
  const [all, setAll] = useState(false);
  const [old, setOld] = useState(false);
  const away = ran.filter((one) => one.row?.archived);
  const live = ran.filter((one) => !one.row?.archived);
  // The one open and those pinned stay in view.
  const listed = all ? live : live.filter((one, at) => at < RUNS || one === run || one.row?.pinned);
  // A day with several runs says each one's time.
  const days = Map.groupBy(ran, (one) => runDay(one.at, now));
  const when = (at: number) => `${runDay(at, now)}${days.get(runDay(at, now))!.length > 1 ? ` ${timeWords(at)}` : ""}`;
  const line = (one: Ran) => <RunRow key={runKey(one)} brief={brief} ran={one} day={when(one.at)} open={one === run} now={now} onOpen={onOpen} />;
  return (
    <>
      <div className="flex h-8 items-center gap-1">
        <h2 title={name} className="min-w-0 flex-1 truncate text-lg font-semibold">
          {name}
        </h2>
        <TooltipIconButton tooltip="Edit the schedule" size="icon-md" onClick={() => openScheduled(each.id)}>
          <Pencil />
        </TooltipIconButton>
        {run?.row && !run.row.archived && (
          <TooltipIconButton tooltip="Archive this chat" size="icon-md" onClick={() => archiveRun(run.row!)}>
            <Archive />
          </TooltipIconButton>
        )}
        <TooltipIconButton tooltip="Delete the schedule" size="icon-md" className="-me-1.5" onClick={() => askDelete({ schedule: each.id })}>
          <Trash />
        </TooltipIconButton>
      </div>
      <p className="mt-1 text-base text-muted-foreground">{each.on ? whenWords(each.when, now) : W.paused}</p>
      <RunAndSwitch each={each} disabled={busy || !online} />
      {failed && (
        <div className="mt-4">
          <Failed error={W.failed(failed)} action={W.dismiss} onAction={dismissFailed} />
        </div>
      )}
      <h3 className="mt-8 text-label text-muted-foreground">{W.runs}</h3>
      <ul aria-label={W.runs} className="-mx-3 mt-1.5 flex flex-col gap-px">
        {listed.map(line)}
      </ul>
      {!all && live.length > listed.length && (
        <button type="button" onClick={() => setAll(true)} className={FOLD}>
          {live.length - listed.length} earlier
          <ChevronRightAlt className="size-icon-xs rotate-90" />
        </button>
      )}
      {away.length > 0 && (
        <>
          <button type="button" aria-expanded={old} onClick={() => setOld(!old)} className={FOLD}>
            {away.length} archived
            <ChevronRightAlt className={cx("size-icon-xs", old && "rotate-90")} />
          </button>
          {old && (
            <ul aria-label="Archived runs" className="-mx-3 flex flex-col gap-px">
              {away.map(line)}
            </ul>
          )}
        </>
      )}
      <h3 className="mt-8 text-label text-muted-foreground">Every run uses</h3>
      <dl className="mt-1.5 flex flex-col">
        {facts.map(([key, value]) => (
          <div key={key} className="flex justify-between gap-4 py-1.5 text-label">
            <dt className="shrink-0 text-muted-foreground">{key}</dt>
            <dd className="min-w-0 text-end wrap-anywhere">{value}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

/** One run: its day and what came of it. It opens in the same tab; one that started no chat has only its menu. */
function RunRow({ brief, ran, day, open, now, onOpen }: { brief: Brief; ran: Ran; day: string; open: boolean; now: number; onOpen: (ran: Ran) => void }) {
  const { at, end, said, row } = ran;
  const items = <RunItems brief={brief} ran={ran} open={open} />;
  const inside = (
    <>
      <Mark end={end} />
      <span className="flex shrink-0 items-center gap-1.5">
        {day}
        {row?.pinned && <Pin role="img" aria-label="Pinned" className="size-icon-xs text-faint-foreground" />}
      </span>
      <span className="ms-auto min-w-0 truncate text-label font-normal text-muted-foreground tabular-nums">{briefOf(ran)}</span>
    </>
  );
  const look = cx("flex w-full items-center gap-3 rounded-surface py-2 ps-3 pe-10 text-start text-base", Boolean(row?.archived) && "text-muted-foreground");
  const tip = `${runTime(at, now)}\n${said}`;
  return (
    <MenuArea items={items} render={<li className="relative" />}>
      {row ? (
        <button type="button" title={tip} aria-current={open || undefined} onClick={() => onOpen(ran)} className={cx(look, "cursor-pointer focus-visible:focus-ring", open ? "bg-fill font-medium" : "hover:bg-fill-faint")}>
          {inside}
        </button>
      ) : (
        <div title={tip} className={look}>
          {inside}
        </div>
      )}
      <span className="absolute inset-y-0 end-2 flex items-center">
        <MenuButton name={runTime(at, now)}>{items}</MenuButton>
      </span>
    </MenuArea>
  );
}
