import { useState } from "react";

import { Button } from "../components/button";
import { TooltipIconButton } from "../components/icon-button";
import { Kbd } from "../components/kbd";
import { SettingsCard } from "../components/settings-card";
import { Switch } from "../components/switch";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { showToast } from "../components/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { Clock } from "../icons/source";
import type { Schedule, When } from "../../../shared/schedules";
import { atWords, readBack, SCHEDULE_WORDS as W } from "../../../shared/scheduled";
import { openScheduled } from "./route";
import { addSchedule, type Given, runSchedule } from "./store";
import { Away, FormRow } from "./advanced";
import { ready, usePicking, WhenRows, whenOf } from "./when";

/** What Home's Schedule picks: when, a run's time limit and decide minutes (0 for none), and whether it works in no checkout. */
export type Timing = { when: When; limit: number; decide: number; scratch: boolean };

/** Home's composer's Schedule, the moon's twin beside it: when, what a run does while you're away, and where it works (`from`, a project's), then Schedule. Nothing starts now. With no prompt yet it only says, in its tip, to write one. */
export function ScheduleChip({ enabled, from, onSchedule }: { enabled: boolean; from?: string | null; onSchedule: (timing: Timing) => void }) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = usePicking();
  const [limit, setLimit] = useState(0);
  // As New schedule's: it decides itself after 10 minutes, so a run never hangs on a question while you're away.
  const [deciding, setDeciding] = useState(true);
  const [decide, setDecide] = useState("10");
  const [scratch, setScratch] = useState(false);
  const when = whenOf(picked);
  const go = () => {
    if (!when || !ready(picked)) return;
    setOpen(false);
    onSchedule({ when, limit, decide: deciding ? Math.min(Math.max(Number(decide) || 10, 1), 1440) : 0, scratch: Boolean(from) && scratch });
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
            <span className="text-xs text-muted-foreground">{enabled ? W.chipLine : W.prompt}</span>
          </span>
        </TooltipContent>
      </Tooltip>
      <PopoverContent side="top" align="end" className="flex w-96 flex-col gap-3 p-3" onKeyDown={(event) => event.key === "Enter" && !event.nativeEvent.isComposing && (event.preventDefault(), go())}>
        <WhenRows value={picked} onChange={setPicked} />
        <p className="text-sm text-quiet-foreground">{when ? readBack(when) : picked.kind === "hourly" || picked.kind === "every" ? W.pickMinute : W.pickTime}</p>
        <Away limit={limit} onLimit={setLimit} deciding={deciding} onDeciding={setDeciding} decide={decide} onDecide={setDecide} />
        {from && (
          <SettingsCard>
            <FormRow label={W.noCheckout} line={scratch ? W.noCheckoutTip : W.from(from)}>
              <Switch aria-label={W.noCheckout} checked={scratch} onCheckedChange={setScratch} />
            </FormRow>
          </SettingsCard>
        )}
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
