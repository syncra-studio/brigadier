import { useState } from "react";

import { cx } from "../components/cx";
import { Input } from "../components/input";
import { Segment, Segmented, SegmentedRoot } from "../components/segmented";
import type { When } from "../../../shared/schedules";
import { DAYS, firstRun, OFTEN, readBack, SCHEDULE_WORDS as W } from "../../../shared/scheduled";

/** What the When controls hold, every kind's at once, so changing how often keeps the time typed. */
export type Picking = { kind: When["kind"]; time: string; minute: string; date: string; days: number[] };

const pad = (n: number) => String(n).padStart(2, "0");
const dateOf = (at: Date) => `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
const tomorrow = () => dateOf(new Date(Date.now() + 86_400_000));

export function picking(when?: When): Picking {
  const start: Picking = { kind: "weekdays", time: "09:00", minute: "0", date: tomorrow(), days: [1] };
  if (!when) return start;
  if (when.kind === "once") {
    const at = new Date(when.at);
    return { ...start, kind: "once", date: dateOf(at), time: `${pad(at.getHours())}:${pad(at.getMinutes())}` };
  }
  if (when.kind === "hourly") return { ...start, kind: "hourly", minute: String(when.minute) };
  return { ...start, ...when };
}

/** The When it says, or null while what's typed isn't a time. */
export function whenOf(picked: Picking): When | null {
  const time = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(picked.time.trim());
  const hhmm = time && `${pad(Number(time[1]))}:${time[2]}`;
  const minute = Number(picked.minute);
  switch (picked.kind) {
    case "once": {
      const at = hhmm && new Date(`${picked.date}T${hhmm}`).getTime();
      return at && !Number.isNaN(at) ? { kind: "once", at } : null;
    }
    case "hourly":
      return picked.minute.trim() !== "" && Number.isInteger(minute) && minute >= 0 && minute < 60 ? { kind: "hourly", minute } : null;
    case "weekly":
      return hhmm ? { kind: "weekly", days: picked.days, time: hhmm } : null;
    default:
      return hhmm ? { kind: picked.kind, time: hhmm } : null;
  }
}

/** It can be made: a time, and one still to come. */
export const ready = (picked: Picking) => {
  const when = whenOf(picked);
  return when !== null && firstRun(when) !== null;
};

export const usePicking = (when?: When) => useState(() => picking(when));

// Segmented's own pill, for the days, where more than one is picked.
const DAY = cx(
  "h-6 w-6 shrink-0 cursor-pointer rounded-capsule border border-transparent text-label text-faint-foreground transition-colors",
  "hover:text-foreground focus-visible:focus-ring data-pressed:bg-fill-subtle data-pressed:text-foreground",
);

/** How often and when, then what that reads as: the same in the composer's Schedule popover and the form. */
export function WhenPicker({ value, onChange }: { value: Picking; onChange: (next: Picking) => void }) {
  const set = (change: Partial<Picking>) => onChange({ ...value, ...change });
  const when = whenOf(value);
  return (
    <div className="flex flex-col gap-2.5">
      <Segmented label={W.often} value={value.kind} options={OFTEN} onChange={(kind) => set({ kind })} fill />
      <div className="flex items-center gap-2">
        {value.kind === "once" && (
          <div className="w-36 shrink-0">
            <Input aria-label={W.date} type="date" value={value.date} onValueChange={(date) => set({ date })} />
          </div>
        )}
        <div className="w-20 shrink-0">
          {value.kind === "hourly" ? (
            <Input aria-label={W.minute} inputMode="numeric" value={value.minute} onValueChange={(minute) => set({ minute })} />
          ) : (
            <Input aria-label={W.time} value={value.time} onValueChange={(time) => set({ time })} />
          )}
        </div>
        {value.kind === "weekly" && (
          <SegmentedRoot aria-label={W.days} multiple value={value.days.map(String)} onValueChange={(days) => set({ days: days.map(Number) })} className="flex items-center gap-0.5">
            {DAYS.map((each) => (
              <Segment key={each.day} value={String(each.day)} aria-label={each.name} className={DAY}>
                {each.letter}
              </Segment>
            ))}
          </SegmentedRoot>
        )}
      </div>
      <p className="text-sm text-quiet-foreground">{when ? readBack(when) : value.kind === "hourly" ? W.pickMinute : W.pickTime}</p>
    </div>
  );
}
