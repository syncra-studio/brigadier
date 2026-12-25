import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import "../note/page.css";
import { SessionOfThread } from "../accounts/limit";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../components/menu";
import { DrawBoundary } from "../components/thread/error-state";
import { showToast } from "../components/toast";
import { useDaemonStatus, useRow } from "../daemon";
import { ArrowLeft, Copy, DotsHorizontal, PauseCircle, Play, Spinner, StopCircle } from "../icons";
import { errorText, run as daemonRun } from "../onboarding/api";
import { ArrivingBubbles, useArriving } from "../peers/live";
import { ArchivedPage } from "../sessions/archived";
import { SessionComposer } from "../session/composer";
import { withAnswers } from "../session/decisions";
import { ThreadDrop } from "../session/files";
import { SentBubbles, useSending } from "../session/sent";
import { Path, PathBar } from "../shell/path-bar";
import { showRow } from "../thread/place";
import { sideSource } from "../thread/side";
import { Thread, type ThreadHandle } from "../thread/thread";
import { pageAsks } from "../../../shared/app-card";
import { runTime, SCHEDULE_WORDS as W } from "../../../shared/scheduled";
import type { Schedule } from "../../../shared/schedules";
import { RunMarks } from "./runs";
import type { Ran } from "./state";

type Props = { schedule: Schedule; name: string; ran: Ran[]; run: Ran; unmerged: boolean; enter: boolean; onBack: () => void; onAgain: () => void; onSwitch: () => void };

/** A run in place of its schedule's page: the note page's bar and paper, with the app's own thread and composer. */
export function RunView({ schedule, name, ran, run, unmerged, enter, onBack, onAgain, onSwitch }: Props) {
  const id = run.run.session!;
  const offline = useDaemonStatus().daemon === null;
  const row = useRow(id);
  const [fade] = useState(enter);
  const [stopping, setStopping] = useState(false);
  const back = useRef<HTMLButtonElement>(null);
  const thread = useRef<ThreadHandle>(null);
  const side = useMemo(() => sideSource(id), [id]);
  const source = useMemo(() => withAnswers(side), [side]);
  const shown = useSyncExternalStore(source.subscribe, source.get);
  const failed = useSyncExternalStore(side.subscribe, side.error);
  const sending = useSending(id);
  const arriving = useArriving(id, source);
  const asking = pageAsks(shown);
  const here = useMemo(() => ({ id, offline, asking }), [id, offline, asking]);
  const busy = ran.some((each) => each.end === "working" || each.end === "needs");
  const live = schedule.on && !schedule.archived;
  // An older run comes to view in the chat its runs share; the newest is at its end, where a chat opens and follows.
  const turn = ran.find((each) => each.run.session === id) === run ? undefined : run.run.turn;
  const placed = useRef<string>(undefined);
  useEffect(() => {
    if (!turn || !shown || placed.current === turn) return;
    const n = shown.items.find((item) => item.turnId === turn)?.n;
    if (n === undefined && shown.before != null) return source.older?.();
    placed.current = turn;
    if (n !== undefined) showRow(id, n);
  }, [turn, shown, id, source]);
  // The row it was opened from has gone, and the focus with it.
  useEffect(() => {
    if (document.activeElement === document.body) back.current?.focus();
  }, []);
  // Escape goes back, unless something is being typed or a menu is open.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const at = event.target as HTMLElement;
      if (event.key !== "Escape" || event.defaultPrevented || !back.current?.checkVisibility() || at.isContentEditable || at.closest("input, textarea") || document.querySelector("[role=menu], [role=listbox], [role=dialog]")) return;
      onBack();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });
  const answer = run.run.how === "done" ? (shown?.items.findLast((item) => item.kind === "message" && item.role === "assistant" && (!run.run.turn || item.turnId === run.run.turn)) as { text?: string } | undefined)?.text : undefined;
  return (
    <section aria-label={`${name}, ${runTime(run.at)}`} data-dotted="" className={cx("note-tab", fade && "motion-safe:animate-fade-in")}>
      <PathBar
        slot="run-top-bar"
        start={
          <TooltipIconButton ref={back} tooltip="Go back" size="icon-md" onClick={onBack}>
            <ArrowLeft />
          </TooltipIconButton>
        }
        end={
          <>
            <RunMarks end={run.end} unmerged={unmerged} />
            <div className="note-capsule">
              {run.end === "working" ? (
                <TooltipIconButton
                  tooltip="Stop this run"
                  size="icon-md"
                  className="rounded-full"
                  disabled={offline || stopping}
                  onClick={() => {
                    if (stopping) return;
                    setStopping(true);
                    void daemonRun(["stop", id])
                      .catch((cause) => showToast(errorText(cause), { tone: "error" }))
                      .finally(() => setStopping(false));
                  }}
                >
                  {stopping ? <Spinner aria-hidden className="size-icon-sm animate-spin motion-reduce:animate-none" /> : <StopCircle />}
                </TooltipIconButton>
              ) : (
                <TooltipIconButton tooltip={W.runNow} size="icon-md" className="rounded-full" disabled={busy || offline} onClick={onAgain}>
                  <Play />
                </TooltipIconButton>
              )}
            </div>
            <div className="note-capsule">
              <DropdownMenu>
                <DropdownMenuTrigger render={<TooltipIconButton tooltip={W.more} size="icon-md" className="rounded-full" />}>
                  <DotsHorizontal />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="note-menu">
                  <DropdownMenuItem
                    className="note-menu-item"
                    disabled={!answer}
                    onClick={() =>
                      void navigator.clipboard.writeText(answer!).then(
                        () => showToast("Copied"),
                        (cause) => showToast(errorText(cause), { tone: "error" }),
                      )
                    }
                  >
                    <Copy aria-hidden />
                    Copy the answer
                  </DropdownMenuItem>
                  <DropdownMenuItem className="note-menu-item" onClick={onSwitch}>
                    {live ? <PauseCircle aria-hidden /> : <Play aria-hidden />}
                    {live ? "Pause schedule" : "Resume schedule"}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </>
        }
      >
        <Path parts={[{ label: W.title }, { label: name, onClick: onBack }, { label: runTime(run.at) }]} />
      </PathBar>
      {row?.archived ? (
        <ArchivedPage row={row} />
      ) : (
        <SessionOfThread value={here}>
          <div className={cx("flex min-h-0 min-w-0 flex-1 flex-col", offline && "opacity-disabled")}>
            <DrawBoundary key={`thread:${id}`} summary="This conversation couldn’t be shown" className="mx-auto min-h-0 w-full max-w-reading flex-1 px-6 pt-8">
              <ThreadDrop owner={id}>
                {failed ? (
                  <ErrorLine
                    size="sm"
                    error={failed === "not_found" ? W.chatGone : `Couldn't load this chat: ${failed}`}
                    className="p-4"
                    actions={
                      failed !== "not_found" && (
                        <Button size="sm" variant="ghost" onClick={side.retry}>
                          {W.retry}
                        </Button>
                      )
                    }
                  />
                ) : (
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
            <SessionComposer key={id} id={id} row={row} offline={offline} source={source} isolated onSent={(cid) => thread.current?.sent(cid)} />
          </div>
        </SessionOfThread>
      )}
    </section>
  );
}
