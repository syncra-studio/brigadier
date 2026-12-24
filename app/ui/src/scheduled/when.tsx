import { type KeyboardEvent, useId, useState } from "react";

import { cx } from "../components/cx";
import { Input } from "../components/input";
import { itemClasses, MenuRow } from "../components/menu";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { Segment, SegmentedRoot } from "../components/segmented";
import { Select, SelectTrigger } from "../components/select";
import { PickerSearch } from "../home/pills";
import { Check } from "../icons";
import { dateOf, DAYS, EVERY, everyOf, MINUTES, MONTH_DAYS, onceAt, SCHEDULE_WORDS as W, timeOf, whenEvery } from "../../../shared/scheduled";
import type { When } from "../../../shared/schedules";

const pad = (n: number) => String(n).padStart(2, "0");

/** "9:05" as "09:05"; nothing for what isn't a time. */
function hhmmOf(text: string): string | undefined {
  const time = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(text);
  return time ? `${pad(Number(time[1]))}:${time[2]}` : undefined;
}
const minuteOf = (text: string) => /^:?([0-5]?\d)$/.exec(text)?.[1]?.padStart(2, "0").replace(/^/, ":");

// Segmented's own pill, for the days, where more than one is picked.
const DAY = cx(
  "h-6 w-6 shrink-0 cursor-pointer rounded-capsule border border-transparent text-label text-faint-foreground transition-colors",
  "hover:text-foreground focus-visible:focus-ring data-pressed:bg-fill-active data-pressed:text-foreground",
);
const HALF_HOURS = Array.from({ length: 48 }, (_, at) => `${pad(Math.floor(at / 2))}:${at % 2 ? "30" : "00"}`);

/** "Every day at 10:00", each part picked where it stands. */
export function WhenSentence({ when, onWhen }: { when: When; onWhen: (when: When) => void }) {
  const time = timeOf(when);
  return (
    <div role="group" aria-label="When" className="flex flex-wrap items-center gap-x-1.5 gap-y-2 text-sm">
      <span>{when.kind === "once" ? "Only" : "Every"}</span>
      <Select label={W.often} align="start" value={everyOf(when)} options={EVERY} onChange={(next) => onWhen(whenEvery(when, next))} />
      {when.kind === "weekly" && (
        <>
          <span>on</span>
          <DaysPick value={when.days.map(String)} onChange={(days) => onWhen({ ...when, days: days.map(Number) })} />
        </>
      )}
      {when.kind === "monthly" && (
        <>
          <span>on the</span>
          <Select label={W.day} align="start" value={String(when.day)} options={MONTH_DAYS} onChange={(day) => onWhen({ ...when, day: Number(day) })} />
        </>
      )}
      {when.kind === "once" && (
        <>
          <span>on</span>
          <div className="w-36">
            <Input aria-label={W.date} type="date" value={dateOf(when.at)} onValueChange={(date) => date && onWhen(onceAt(date, time))} />
          </div>
        </>
      )}
      <span>at</span>
      {when.kind === "hourly" || when.kind === "every" ? (
        <TimeSelect value={`:${pad(when.minute)}`} slots={MINUTES} none={W.pickMinute} typed={minuteOf} onChange={(next) => onWhen({ ...when, minute: Number(next.slice(1)) })} />
      ) : (
        <TimePick value={time} onChange={(next) => onWhen(when.kind === "once" ? onceAt(dateOf(when.at), next) : { ...when, time: next })} />
      )}
    </div>
  );
}

/** Weekdays, any number of them, by their number: "0" is Sunday. */
export const DaysPick = ({ value, onChange }: { value: string[]; onChange: (days: string[]) => void }) => (
  <SegmentedRoot aria-label={W.days} multiple value={value} onValueChange={onChange} className="flex items-center gap-0.5">
    {DAYS.map((each) => (
      <Segment key={each.day} value={String(each.day)} aria-label={each.name} title={each.name} className={DAY}>
        {each.letter}
      </Segment>
    ))}
  </SegmentedRoot>
);

/** A time of day, "09:00". */
export const TimePick = ({ value, onChange }: { value: string; onChange: (time: string) => void }) => <TimeSelect value={value} slots={HALF_HOURS} none={W.pickTime} typed={hhmmOf} onChange={onChange} />;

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
    if (event.key === "Enter" && !event.metaKey && !event.ctrlKey) event.preventDefault(), pick(shown[at]);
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
      <PopoverContent side="bottom" align="start" className="w-48">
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
