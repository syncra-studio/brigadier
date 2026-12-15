import type { ReactNode } from "react";

import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { SettingsCard } from "../components/settings-card";
import { useDaemon } from "../daemon";
import { CheckCircle, PauseCircle } from "../icons";
import { SidebarError } from "../icons/sidebar";
import { leavePlace } from "../sidebar/in-place";
import { SidebarMark } from "../sidebar/row";
import { type SessionRow, useStatusWords } from "../sidebar/words";
import { peek } from "../../../shared/markdown";
import { dayTitle, endWords, runWords, SCHEDULE_WORDS as W, timeWords, tookWords } from "../../../shared/scheduled";
import type { Schedule, ScheduleRun } from "../../../shared/schedules";

type Ran = { schedule: Schedule; run: ScheduleRun; at: number; row?: SessionRow; newest: boolean };

/** Every run of every schedule, newest first, a card for each day; `match` narrows them to the search's. */
export function Runs({ schedules, match }: { schedules: Schedule[]; match: (words: string) => boolean }) {
  const rows = new Map(useDaemon().rows?.map((row) => [row.id, row as SessionRow]));
  const seen = new Set<string>();
  const all: Ran[] = schedules
    .flatMap((schedule) => schedule.runs.map((run) => ({ schedule, run, at: run.ran ?? run.due })))
    .sort((a, b) => b.at - a.at)
    .map((each) => {
      const chat = each.run.session;
      const newest = chat !== undefined && !seen.has(chat);
      if (chat) seen.add(chat);
      return { ...each, row: chat ? rows.get(chat) : undefined, newest };
    });
  const days = Map.groupBy(
    all.filter(({ schedule, run, row }) => match([schedule.name, run.said, run.error, row?.title].join(" "))),
    (each) => dayTitle(each.at),
  );
  if (!days.size) return <EmptyState title={all.length ? W.noMatch : W.noRuns} className="px-1" />;
  return [...days].map(([day, runs]) => (
    <section key={day} className="flex flex-col gap-2">
      <h2 className="px-1 text-xs font-medium text-muted-foreground">{day}</h2>
      <SettingsCard>
        {runs.map((each) => (each.row ? <Live key={`${each.schedule.id} ${each.run.due} ${each.at}`} {...each} row={each.row} /> : <Line key={`${each.schedule.id} ${each.run.due} ${each.at}`} {...each} {...came(each.run, each.run.session ? W.chatGone : null)} />))}
      </SettingsCard>
    </section>
  ));
}

type Came = { mark?: ReactNode; said: string | null };
const ALERT = <SidebarError className="size-icon-md rotate-180 text-destructive" />;

/** What Rust kept of the run; `else_` where it kept nothing: not over yet, or from before it did. */
function came(run: ScheduleRun, else_: string | null): Came {
  if (run.error) return { mark: ALERT, said: run.error };
  if (run.how === "done") return { mark: <CheckCircle className="size-icon-md text-group-green" />, said: run.said ? peek(run.said) : else_ };
  if (run.how === "stopped") return { mark: <PauseCircle className="size-icon-md text-muted-foreground" />, said: endWords(run.how) };
  if (run.how) return { mark: ALERT, said: run.said ? peek(run.said) : endWords(run.how) };
  return { said: else_ ?? runWords(run) };
}

/** A run whose chat is still there: while it works or waits for you, as the sidebar says it. */
function Live(each: Ran & { row: SessionRow }) {
  const { run, row, newest } = each;
  const words = useStatusWords(row);
  const going = newest && !run.error && run.how !== "done" && (row.mark === "working" || row.mark === "needs" || !run.how);
  return <Line {...each} {...(going ? { mark: <SidebarMark mark={row.mark} label={words ?? ""} row={row} />, said: words ?? row.title } : came(run, row.title))} />;
}

function Line({ schedule, run, at, row, mark, said }: Ran & Came) {
  const line = (
    <>
      <span className="flex w-5 shrink-0 justify-center">{mark}</span>
      <span className="w-10 shrink-0 text-quiet-foreground @min-card-one-row:w-30">{timeWords(at)}</span>
      {/* The name over what came of it where the page is narrow (the Library's pane). */}
      <span className="flex min-w-0 flex-1 flex-col @min-card-one-row:flex-row @min-card-one-row:gap-3">
        <span className="truncate font-medium @min-card-one-row:w-45 @min-card-one-row:shrink-0">{schedule.name}</span>
        <span className="min-w-0 truncate text-quiet-foreground @min-card-one-row:flex-1">{said}</span>
      </span>
      {run.took !== undefined && <span className="shrink-0 text-xs text-faint-foreground">{tookWords(run.took)}</span>}
    </>
  );
  const look = "flex w-full items-center gap-3 px-4 py-2 text-start text-sm";
  const title = runWords(run) ?? run.said;
  if (!row) return <div title={title} className={look}>{line}</div>;
  return (
    <button type="button" title={title} onClick={() => (leavePlace(), void (window.location.hash = `#thread/${encodeURIComponent(row.id)}`))} className={cx(look, "cursor-pointer hover:bg-fill-subtle focus-visible:focus-ring")}>
      {line}
    </button>
  );
}
