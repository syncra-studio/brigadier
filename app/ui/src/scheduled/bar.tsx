import { type ReactNode, useEffect, useState } from "react";

import { useNow } from "../accounts/api";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { showToast } from "../components/toast";
import { useOnline } from "../daemon";
import { Spinner } from "../icons";
import { PAGES } from "../shell/tab-kinds";
import { barLine, SCHEDULE_WORDS as W } from "../../../shared/scheduled";
import { editInPage, openScheduled } from "./route";
import { type Brief, useBriefs } from "./state";
import { dismissFailed, runSchedule, setScheduleOn, useScheduled } from "./store";

/** What a row over a schedule's chat has: when it runs, which gives way first, then Run now, Pause or Resume, Edit, and what's added. */
export function ScheduleTools({ brief, className, children }: { brief: Brief; className?: string; children?: ReactNode }) {
  const schedule = brief.each;
  const now = useNow();
  const online = useOnline();
  const { saving, failed } = useScheduled();
  const [busy, setBusy] = useState<"run" | "toggle" | null>(null);
  useEffect(() => {
    if (!busy || saving) return;
    if (failed) {
      showToast(W.failed(failed), { tone: "error" });
      dismissFailed();
    } else if (busy === "run") {
      showToast("Chat started", { tone: "success" });
    }
    setBusy(null);
  }, [busy, saving, failed]);
  const off = !online || saving;
  return (
    <>
      <span className={cx("min-w-0 flex-1 truncate text-muted-foreground", className)}>{barLine(schedule, now)}</span>
      <span className="app-no-drag flex min-w-0 items-center gap-1">
        <Button
          variant="soft"
          size="xs"
          disabled={off || brief.busy}
          onClick={() => {
            setBusy("run");
            runSchedule(schedule.id);
          }}
        >
          {busy === "run" && saving && <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" />}
          {W.runNow}
        </Button>
        {!schedule.archived && (
          <Button
            variant="ghost"
            size="xs"
            disabled={off}
            onClick={() => {
              setBusy("toggle");
              setScheduleOn(schedule.id, !schedule.on);
            }}
          >
            {busy === "toggle" && saving && <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" />}
            {schedule.on ? W.pause : W.resume}
          </Button>
        )}
        <Button variant="ghost" size="xs" onClick={() => editInPage(schedule.id)}>
          {W.editItem}
        </Button>
        {children}
      </span>
    </>
  );
}

/** The slim bar over a schedule's chat in a split, while the schedule is there; alone, its breadcrumb row has the same (shell/app-page.tsx). */
export function RunBar({ id }: { id: string }) {
  const brief = useBriefs()?.find(({ each }) => each.id === id);
  if (!brief) return null;
  return (
    <div className="flex h-11 shrink-0 items-center gap-2 border-b border-divider ps-4 pe-3 text-sm">
      <PAGES.scheduled.icon aria-hidden className={cx("size-icon-md shrink-0", PAGES.scheduled.ink)} />
      <ScheduleTools brief={brief} />
    </div>
  );
}

/** Over the chat that sets a schedule up: where it's kept, which no space lists. */
export function SetupBar() {
  return (
    <div className="flex h-11 shrink-0 items-center gap-2 border-b border-divider ps-4 pe-3 text-sm">
      <PAGES.scheduled.icon aria-hidden className={cx("size-icon-md shrink-0", PAGES.scheduled.ink)} />
      <span className="min-w-0 truncate text-muted-foreground">{W.setupLine}</span>
      <Button variant="ghost" size="xs" className="ms-auto shrink-0" onClick={() => openScheduled()}>
        {W.open}
      </Button>
    </div>
  );
}
