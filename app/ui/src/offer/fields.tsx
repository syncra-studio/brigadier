// A setup or suggestion card's details, each in the app's own control for its type.
import { type ReactNode, useId, useState } from "react";

import type { OfferField } from "../../../shared/offer";
import { OFFER_WORDS as W, type OfferFields } from "../../../shared/offer-state";
import { MINUTES, MONTH_DAYS } from "../../../shared/scheduled";
import { Button } from "../components/button";
import { Input } from "../components/input";
import { Select } from "../components/select";
import { Textarea } from "../components/textarea";
import { Eye, EyeOff } from "../icons/settings";
import { DaysPick, TimePick } from "../scheduled/when";

type Control = { field: OfferField; value: string; onChange: (next: string) => void };

/** A schedule's day of the month and its minute are typed on the wire, and picked here as Scheduled picks them. */
function picks({ key, only }: OfferField, value: string) {
  if (only?.key !== "repeat") return null;
  if (key === "day") return MONTH_DAYS;
  if (key !== "minute") return null;
  const all = MINUTES.map((label) => ({ value: String(Number(label.slice(1))), label }));
  return all.some((each) => each.value === value) ? all : [...all, { value, label: `:${value.padStart(2, "0")}` }];
}

const isWhen = (field: OfferField) => field.type === "days" || field.type === "date" || field.type === "time" || !!picks(field, field.value);

/** Each on a row of its own, but how often, on which days and when are one answer: they share the first's. */
function rowsOf(asked: OfferField[]): OfferField[][] {
  const rows: OfferField[][] = [];
  for (const field of asked) {
    const before = rows.at(-1)?.at(-1);
    if (before && isWhen(field) && (isWhen(before) || before.type === "choice")) rows.at(-1)!.push(field);
    else rows.push([field]);
  }
  return rows;
}

export function Fields({ of, disabled }: { of: OfferFields; disabled: boolean }) {
  return (
    // The fieldset stops every control in it at once.
    <fieldset disabled={disabled} className="flex min-w-0 flex-col gap-3 @card-narrow:gap-2">
      {rowsOf(of.asked).map((fields) => (
        <FieldRow key={fields[0]!.key} fields={fields} of={of} />
      ))}
    </fieldset>
  );
}

function FieldRow({ fields, of }: { fields: OfferField[]; of: OfferFields }) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1 @card-narrow:flex-row @card-narrow:gap-3">
      <span aria-hidden className="flex shrink-0 items-center text-label text-muted-foreground @card-narrow:min-h-control-md @card-narrow:w-32 @card-narrow:self-start">
        {fields[0]!.label}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-h-control-md min-w-0 flex-wrap items-center gap-2">
          {fields.map((field) => (
            <FieldControl key={field.key} field={field} value={of.value(field)} onChange={(next) => of.set(field, next)} hint={field.hint && !picks(field, field.value) ? `${id}${field.key}` : undefined} />
          ))}
        </div>
        {fields.map(
          (field) =>
            field.hint &&
            !picks(field, field.value) && (
              <p key={field.key} id={`${id}${field.key}`} className="text-xs text-quiet-foreground">
                {field.hint}
              </p>
            ),
        )}
      </div>
    </div>
  );
}

function FieldControl({ field, value, onChange, hint }: Control & { hint?: string }): ReactNode {
  const [shown, setShown] = useState(false);
  const named = { "aria-label": field.label, "aria-describedby": hint, placeholder: field.optional ? W.optional : undefined };
  switch (field.type) {
    case "time":
      return <TimePick value={value} onChange={onChange} />;
    case "days":
      return <DaysPick value={value.split(",").filter(Boolean)} onChange={(days) => onChange(days.sort().join(","))} />;
    case "choice":
      return <Select label={field.label} align="start" value={value} options={field.options ?? []} onChange={onChange} />;
    case "date":
      return (
        <div className="w-36">
          <Input {...named} type="date" value={value} onValueChange={onChange} />
        </div>
      );
    case "long":
      return (
        <div className="w-full">
          <Textarea {...named} value={value} onChange={(event) => onChange(event.target.value)} />
        </div>
      );
    case "secret":
      return (
        <div className="flex w-full items-center gap-1.5">
          <Input {...named} type={shown ? "text" : "password"} autoComplete="new-password" spellCheck={false} value={value} onValueChange={onChange} />
          <Button variant="ghost" size="icon-sm" aria-label={shown ? "Hide value" : "Show value"} onClick={() => setShown(!shown)}>
            {shown ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
          </Button>
        </div>
      );
    default: {
      const options = picks(field, value);
      if (options) return <Select label={field.label} align="start" value={value} options={options} onChange={onChange} />;
      return <Input {...named} value={value} onValueChange={onChange} />;
    }
  }
}
