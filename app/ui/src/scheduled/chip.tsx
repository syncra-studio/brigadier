import { useState } from "react";

import { Button } from "../components/button";
import { TooltipIconButton } from "../components/icon-button";
import { Kbd } from "../components/kbd";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { showToast } from "../components/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { Clock } from "../icons/source";
import type { Schedule, When } from "../../../shared/schedules";
import { atWords, SCHEDULE_WORDS as W } from "../../../shared/scheduled";
import { openScheduled } from "./route";
import { addSchedule, type Given, runSchedule } from "./store";
import { ready, usePicking, WhenPicker, whenOf } from "./when";

/** Home's composer's Schedule, the moon's twin beside it: how often and when, then Schedule. Nothing starts now. With no prompt yet it only says, in its tip, to write one. */
export function ScheduleChip({ enabled, from, onSchedule }: { enabled: boolean; from?: string | null; onSchedule: (when: When) => void }) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = usePicking();
  const go = () => {
    const when = whenOf(picked);
    if (!when || !ready(picked)) return;
    setOpen(false);
    onSchedule(when);
  };
  return (
    <Popover open={open && enabled} onOpenChange={(next) => setOpen(next && enabled)}>
      <Tooltip>
        <TooltipTrigger delay={0} closeOnClick={enabled} render={<PopoverTrigger render={<TooltipIconButton tip={false} tooltip={W.schedule} look="bar" className="rounded-capsule! aria-expanded:text-link" aria-disabled={!enabled || undefined} />} />}>
          <Clock />
        </TooltipTrigger>
        <TooltipContent side="bottom">
          <span className="flex flex-col gap-0.5">
            <span>{W.schedule}</span>
            <span className="text-xs text-muted-foreground">{enabled ? W.noneLine : W.prompt}</span>
          </span>
        </TooltipContent>
      </Tooltip>
      <PopoverContent side="top" align="end" className="flex w-96 flex-col gap-3 p-3" onKeyDown={(event) => event.key === "Enter" && !event.nativeEvent.isComposing && (event.preventDefault(), go())}>
        <WhenPicker value={picked} onChange={setPicked} />
        {from && <p className="truncate text-xs text-muted-foreground">{W.from(from)}</p>}
        <Button className="self-end" disabled={!ready(picked)} onClick={go}>
          {W.schedule}
          <Kbd>↵</Kbd>
        </Button>
      </PopoverContent>
    </Popover>
  );
}

/** Adds a schedule made from a draft; `done` once Rust has it, then the toast with Run now and View; else why not. */
export function scheduleDraft(given: Given, done: () => void): void {
  addSchedule(given, (made: Schedule | null, error?: string) => {
    if (!made) return void showToast(W.failed(error ?? ""), { tone: "error" });
    done();
    showToast(W.scheduled(made.next === null ? null : atWords(made.next)), {
      stays: true,
      actions: [
        { label: W.runNow, run: () => runSchedule(made.id) },
        { label: W.view, run: () => openScheduled(made.id) },
      ],
    });
  });
}
