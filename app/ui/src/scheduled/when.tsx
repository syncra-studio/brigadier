import { useState } from "react";

import { cx } from "../components/cx";
import { Input } from "../components/input";
import { Segment, SegmentedRoot } from "../components/segmented";
import { Select } from "../components/select";
import { SettingsCard } from "../components/settings-card";
import { HALF_HOURS, hhmmOf, TimeSelect } from "../components/time-select";
import type { When } from "../../../shared/schedules";
import { FormRow } from "./advanced";
import { DAYS, dayOfMonth, EVERY_HOURS, firstRun, OFTEN, SCHEDULE_WORDS as W } from "../../../shared/scheduled";

/** What the When controls hold, every kind's at once, so changing how often keeps the time typed. */
type Picking = { kind: When["kind"]; time: string; minute: string; date: string; days: number[]; hours: string; day: string };

const pad = (n: number) => String(n).padStart(2, "0");
const dateOf = (at: Date) => `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
const tomorrow = () => dateOf(new Date(Date.now() + 86_400_000));

function picking(when?: When): Picking {
  const start: Picking = { kind: "weekdays", time: "09:00", minute: "0", date: tomorrow(), days: [1], hours: "4", day: "1" };
  if (!when) return start;
  if (when.kind === "once") {
    const at = new Date(when.at);
    return { ...start, kind: "once", date: dateOf(at), time: `${pad(at.getHours())}:${pad(at.getMinutes())}` };
  }
  if (when.kind === "hourly") return { ...start, kind: "hourly", minute: String(when.minute) };
  if (when.kind === "every") return { ...start, kind: "every", minute: String(when.minute), hours: String(when.hours) };
  if (when.kind === "monthly") return { ...start, kind: "monthly", day: String(when.day), time: when.time };
  return { ...start, ...when };
}

/** The When it says, or null while what's typed isn't a time. */
export function whenOf(picked: Picking): When | null {
  const hhmm = hhmmOf(picked.time.trim());
  const minute = Number(picked.minute);
  switch (picked.kind) {
    case "once": {
      const at = hhmm && new Date(`${picked.date}T${hhmm}`).getTime();
      return at && !Number.isNaN(at) ? { kind: "once", at } : null;
    }
    case "hourly":
    case "every": {
      if (picked.minute.trim() === "" || !Number.isInteger(minute) || minute < 0 || minute >= 60) return null;
      return picked.kind === "hourly" ? { kind: "hourly", minute } : { kind: "every", hours: Number(picked.hours), minute };
    }
    case "weekly":
      return hhmm ? { kind: "weekly", days: picked.days, time: hhmm } : null;
    case "monthly":
      return hhmm ? { kind: "monthly", day: Number(picked.day), time: hhmm } : null;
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

const Days = ({ value, onChange }: { value: number[]; onChange: (days: number[]) => void }) => (
  <SegmentedRoot aria-label={W.days} multiple value={value.map(String)} onValueChange={(days) => onChange(days.map(Number))} className="flex items-center gap-0.5">
    {DAYS.map((each) => (
      <Segment key={each.day} value={String(each.day)} aria-label={each.name} className={DAY}>
        {each.letter}
      </Segment>
    ))}
  </SegmentedRoot>
);

const REPEATS = OFTEN.map(({ value, repeat }) => ({ value, label: repeat }));
const HOURS = EVERY_HOURS.map((hours) => ({ value: String(hours), label: W.hoursApart(hours) }));
const MONTH_DAYS = Array.from({ length: 28 }, (_, at) => ({ value: String(at + 1), label: dayOfMonth(at + 1) }));

/** The form's: how often, then its days or its date, then the time, a row each. */
export function WhenRows({ value, onChange }: { value: Picking; onChange: (next: Picking) => void }) {
  const set = (change: Partial<Picking>) => onChange({ ...value, ...change });
  return (
    <SettingsCard>
      <FormRow label={W.repeat}>
        <Select label={W.repeat} value={value.kind} options={REPEATS} onChange={(kind) => set({ kind })} />
      </FormRow>
      {value.kind === "weekly" && (
        <FormRow label={W.days}>
          <Days value={value.days} onChange={(days) => set({ days })} />
        </FormRow>
      )}
      {value.kind === "every" && (
        <FormRow label={W.every}>
          <Select label={W.every} value={value.hours} options={HOURS} onChange={(hours) => set({ hours })} />
        </FormRow>
      )}
      {value.kind === "monthly" && (
        <FormRow label={W.day}>
          <Select label={W.day} value={value.day} options={MONTH_DAYS} onChange={(day) => set({ day })} />
        </FormRow>
      )}
      {value.kind === "once" && (
        <FormRow label={W.date}>
          <div className="w-36">
            <Input aria-label={W.date} type="date" value={value.date} onValueChange={(date) => set({ date })} />
          </div>
        </FormRow>
      )}
      <FormRow label={W.time}>
        {value.kind === "hourly" || value.kind === "every" ? (
          <TimeSelect label={W.time} value={`:${value.minute.padStart(2, "0")}`} slots={MINUTES} none={W.pickMinute} typed={(text) => /^:?([0-5]?\d)$/.exec(text)?.[1]?.padStart(2, "0").replace(/^/, ":")} onChange={(at) => set({ minute: String(Number(at.slice(1))) })} />
        ) : (
          <TimeSelect label={W.time} value={value.time} slots={HALF_HOURS} none={W.pickTime} typed={hhmmOf} onChange={(time) => set({ time })} />
        )}
      </FormRow>
    </SettingsCard>
  );
}

const MINUTES = Array.from({ length: 12 }, (_, at) => `:${pad(at * 5)}`);
