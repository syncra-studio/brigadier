import { useState } from "react";

import { Button } from "../components/button";
import { ComposerPill, PillDivider } from "../components/composer/composer";
import { Kbd } from "../components/kbd";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { showToast } from "../components/toast";
import { Clock } from "../icons/source";
import type { Schedule, When } from "../../../shared/schedules";
import { atWords, SCHEDULE_WORDS as W } from "../../../shared/scheduled";
import { openScheduled } from "./route";
import { addSchedule, type Given, runSchedule } from "./store";
import { ready, usePicking, WhenPicker, whenOf } from "./when";

/** Home's composer's Schedule, beside the moon, once there's a prompt: how often and when, then Schedule. Nothing starts now. */
export function ScheduleChip({ enabled, onSchedule }: { enabled: boolean; onSchedule: (when: When) => void }) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = usePicking();
  const go = () => {
    const when = whenOf(picked);
    if (!when || !ready(picked)) return;
    setOpen(false);
    onSchedule(when);
  };
  return (
    <>
      <PillDivider />
      <Popover open={open && enabled} onOpenChange={setOpen}>
        <PopoverTrigger render={<ComposerPill disabled={!enabled} />}>
          <Clock />
          <span>{W.schedule}</span>
        </PopoverTrigger>
        <PopoverContent side="top" align="end" className="flex w-96 flex-col gap-3 p-3" onKeyDown={(event) => event.key === "Enter" && !event.nativeEvent.isComposing && (event.preventDefault(), go())}>
          <WhenPicker value={picked} onChange={setPicked} />
          <Button className="self-end" disabled={!ready(picked)} onClick={go}>
            {W.schedule}
            <Kbd>↵</Kbd>
          </Button>
        </PopoverContent>
      </Popover>
    </>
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
