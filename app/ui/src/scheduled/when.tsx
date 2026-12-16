import { type KeyboardEvent, useId, useState } from "react";

import { cx } from "../components/cx";
import { Input } from "../components/input";
import { itemClasses, MenuRow } from "../components/menu";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { Segment, Segmented, SegmentedRoot } from "../components/segmented";
import { Select, SelectTrigger } from "../components/select";
import { SettingsCard } from "../components/settings-card";
import { PickerSearch } from "../home/pills";
import { Check } from "../icons";
import type { When } from "../../../shared/schedules";
import { FormRow } from "./advanced";
import { DAYS, dayOfMonth, EVERY_HOURS, firstRun, OFTEN, readBack, SCHEDULE_WORDS as W } from "../../../shared/scheduled";

/** What the When controls hold, every kind's at once, so changing how often keeps the time typed. */
export type Picking = { kind: When["kind"]; time: string; minute: string; date: string; days: number[]; hours: string; day: string };

const pad = (n: number) => String(n).padStart(2, "0");
const dateOf = (at: Date) => `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
const tomorrow = () => dateOf(new Date(Date.now() + 86_400_000));

/** "9:05" as "09:05"; nothing for what isn't a time. */
function hhmmOf(text: string): string | undefined {
  const time = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(text);
  return time ? `${pad(Number(time[1]))}:${time[2]}` : undefined;
}

export function picking(when?: When): Picking {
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

// The popover's row fits five; the form has every kind.
const SIDE_BY_SIDE = OFTEN.filter((each) => each.value !== "every" && each.value !== "monthly");

/** How often and when, then what that reads as: the same in the composer's Schedule popover and the form. */
export function WhenPicker({ value, onChange }: { value: Picking; onChange: (next: Picking) => void }) {
  const set = (change: Partial<Picking>) => onChange({ ...value, ...change });
  const when = whenOf(value);
  return (
    <div className="flex flex-col gap-2.5">
      <Segmented label={W.often} value={value.kind} options={SIDE_BY_SIDE} onChange={(kind) => set({ kind })} fill />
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
        {value.kind === "weekly" && <Days value={value.days} onChange={(days) => set({ days })} />}
      </div>
      <p className="text-sm text-quiet-foreground">{when ? readBack(when) : value.kind === "hourly" ? W.pickMinute : W.pickTime}</p>
    </div>
  );
}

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
          <TimeSelect value={`:${value.minute.padStart(2, "0")}`} slots={MINUTES} none={W.pickMinute} typed={(text) => /^:?([0-5]?\d)$/.exec(text)?.[1]?.padStart(2, "0").replace(/^/, ":")} onChange={(at) => set({ minute: String(Number(at.slice(1))) })} />
        ) : (
          <TimeSelect value={value.time} slots={HALF_HOURS} none={W.pickTime} typed={hhmmOf} onChange={(time) => set({ time })} />
        )}
      </FormRow>
    </SettingsCard>
  );
}

const MINUTES = Array.from({ length: 12 }, (_, at) => `:${pad(at * 5)}`);
const HALF_HOURS = Array.from({ length: 48 }, (_, at) => `${pad(Math.floor(at / 2))}:${at % 2 ? "30" : "00"}`);

/** A time from a list, or any other one typed over it. ↑/↓ move over the list, Enter picks. */
function TimeSelect({ value, slots, none, typed, onChange }: { value: string; slots: string[]; none: string; typed: (text: string) => string | undefined; onChange: (time: string) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const list = useId();
  const text = query.trim();
  const exact = text ? typed(text) : undefined;
  const found = slots.filter((each) => each.includes(text) && each !== exact);
  const shown = exact ? [exact, ...found] : found;
  const pick = (time: string | undefined) => time && (onChange(time), setOpen(false));
  const onKeyDown = (event: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (event.key === "Enter") event.preventDefault(), pick(shown[at]);
    else if (step && shown.length) event.preventDefault(), setAt((at + step + shown.length) % shown.length);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setQuery("");
        setAt(Math.max(0, slots.indexOf(value)));
      }}
    >
      <PopoverTrigger render={<SelectTrigger label={W.time}>{value}</SelectTrigger>} />
      <PopoverContent side="bottom" align="end" className="w-48">
        <PickerSearch list={list} label={W.typeTime} value={query} onChange={(next) => (setQuery(next), setAt(0))} onKeyDown={onKeyDown} />
        <div id={list} role="listbox" aria-label={W.time} className="max-h-command-list overflow-y-auto">
          {shown.map((each, index) => (
            <button
              key={each}
              ref={index === at ? (row) => row?.scrollIntoView({ block: "nearest" }) : undefined}
              type="button"
              role="option"
              aria-selected={each === value}
              data-highlighted={index === at || undefined}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => pick(each)}
              className={cx(itemClasses, "w-full text-start hover:bg-fill")}
            >
              <MenuRow title={each} hint={each === value && <Check aria-hidden />} />
            </button>
          ))}
          {shown.length === 0 && <p className="px-2 py-1 text-sm text-muted-foreground">{none}</p>}
        </div>
      </PopoverContent>
    </Popover>
  );
}
