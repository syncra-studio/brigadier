import { type KeyboardEvent, useId, useState } from "react";

import { PickerSearch } from "../home/pills";
import { Check } from "../icons";
import { SCHEDULE_WORDS as W } from "../../../shared/scheduled";
import { cx } from "./cx";
import { itemClasses, MenuRow } from "./menu";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";
import { SelectTrigger } from "./select";

const pad = (n: number) => String(n).padStart(2, "0");
export const HALF_HOURS = Array.from({ length: 48 }, (_, at) => `${pad(Math.floor(at / 2))}:${at % 2 ? "30" : "00"}`);

/** "9:05" as "09:05"; nothing for what isn't a time. */
export function hhmmOf(text: string): string | undefined {
  const time = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(text);
  return time ? `${pad(Number(time[1]))}:${time[2]}` : undefined;
}

/** A time from a list, or any other one typed over it. ↑/↓ move over the list, Enter picks. */
export function TimeSelect({ label, value, slots, none, typed, onChange, placeholder, ...trigger }: {
  label: string;
  value: string;
  slots: string[];
  /** What the list says when nothing in it fits what's typed. */
  none: string;
  typed: (text: string) => string | undefined;
  onChange: (time: string) => void;
  /** What the pill says, grey, with no time yet. */
  placeholder?: string;
  id?: string;
  disabled?: boolean;
  "aria-describedby"?: string;
}) {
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
      <PopoverTrigger disabled={trigger.disabled} render={<SelectTrigger {...trigger} label={label} placeholder={!value}>{value || placeholder}</SelectTrigger>} />
      <PopoverContent side="bottom" align="end" className="w-48">
        <PickerSearch list={list} label={W.typeTime} value={query} onChange={(next) => (setQuery(next), setAt(0))} onKeyDown={onKeyDown} />
        <div id={list} role="listbox" aria-label={label} className="max-h-command-list overflow-y-auto">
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
