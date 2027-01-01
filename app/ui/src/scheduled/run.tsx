import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";

import { SessionOfThread } from "../accounts/limit";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { DrawBoundary } from "../components/thread/error-state";
import { left, openThread, useOnline, useRow, useThreadStatus } from "../daemon";
import { ArrowRight } from "../icons";
import { ArrivingBubbles, useArriving } from "../peers/live";
import { SessionComposer } from "../session/composer";
import { answeringSource } from "../session/decisions";
import { ThreadDrop } from "../session/files";
import { SentBubbles, useSending } from "../session/sent";
import { ArchivedPage } from "../sessions/archived";
import { useSettings } from "../settings/api";
import { CHAT, closeTab, replaceTab, type Tab, useTabs, useTabsFromRust } from "../shell/tab-store";
import { TabbedMain } from "../shell/tab-views";
import { useReadTo } from "../sidebar/seen";
import { type Source, Thread, type ThreadHandle } from "../thread/thread";
import { pageAsks } from "../../../shared/app-card";
import { runTime, SCHEDULE_WORDS as W } from "../../../shared/scheduled";
import { RunBar } from "./bar";
import { Failed } from "./coming";
import { MenuButton, RunItems } from "./menus";
import { openRun } from "./route";
import { useBriefs } from "./state";
import { dismissFailed, useScheduled } from "./store";

/** A run in its tab: its chat under its schedule's bar, and the chat's own tabs, which Scheduled's strip lists. Another of the schedule's chats takes its place in the same tab. */
export function RunTab({ owner, tab, active }: { owner: string; tab: Tab; active: boolean }) {
  const id = tab.target ?? "";
  const online = useOnline();
  const briefs = useBriefs();
  const { failed } = useScheduled();
  const full = useSettings().value?.thread_width === "full";
  const brief = briefs?.find((each) => each.ran.some((ran) => ran.run.session === id));
  const run = brief?.ran.find((each) => each.run.session === id);
  const row = useRow(id);
  useTabsFromRust(id);
  // The open thread while it's in front, as any chat: its cards, its tabs and its board read that one.
  useLayoutEffect(() => void (active && openThread(id)), [id, active]);
  // Behind one of its tabs it stays unread, as any chat.
  const read = useTabs(id).active === CHAT;
  useReadTo(row && id, row?.finished ?? 0, active && read);

  // Deleted while it's open: its schedule's newest run takes its place, else the tab goes, as it does behind another, so none comes to the front.
  const was = useRef<string>(undefined);
  useEffect(() => {
    if (brief) was.current = brief.each.id;
    if (brief || !briefs || !was.current) return;
    const left = briefs.find((each) => each.each.id === was.current)?.ran.find((each) => each.row && !each.row.archived);
    if (left && active) replaceTab(owner, tab.id, "run", left.row!.id);
    else closeTab(owner, tab.id);
  }, [brief, briefs, owner, tab.id, active]);

  const next = briefs?.filter((each) => each !== brief && !each.each.archived && each.news && each.news.kind !== "working").sort((a, b) => Number(b.news!.kind === "needs") - Number(a.news!.kind === "needs") || a.news!.ran.at - b.news!.ran.at)[0];
  return (
    <TabbedMain owner={id} shown={active}>
      <section aria-label={brief ? `${brief.name}${run ? `, ${runTime(run.at)}` : ""}` : W.runs} className={cx("flex min-h-0 flex-1 flex-col", full && "reading-full")}>
        {brief && (
          <RunBar id={brief.each.id}>
            {run && (
              <MenuButton name="Chat">
                <RunItems brief={brief} ran={run} open />
              </MenuButton>
            )}
            {next && (
              <span className="flex max-w-48 min-w-0">
                <Button variant="ghost" size="xs" title={next.name} className="max-w-full text-muted-foreground" onClick={() => openRun(next.news!.ran.row!.id)}>
                  <span className="truncate">Next: {next.name}</span>
                  <ArrowRight />
                </Button>
              </span>
            )}
          </RunBar>
        )}
        {failed && (
          <div className="px-4 pt-4">
            <Failed error={W.failed(failed)} action={W.dismiss} onAction={dismissFailed} />
          </div>
        )}
        {row?.archived ? <ArchivedPage row={row} /> : <Chat key={id} id={id} active={active} offline={!online} />}
      </section>
    </TabbedMain>
  );
}

/** The run's chat: the app's own thread and composer. */
function Chat({ id, active, offline }: { id: string; active: boolean; offline: boolean }) {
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
