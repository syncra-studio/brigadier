// A setup or suggestion card's details, each in the app's own control for its type.
import { type ReactNode, useId, useState } from "react";

import type { OfferField } from "../../../shared/offer";
import { OFFER_WORDS as W, type OfferFields } from "../../../shared/offer-state";
import { Button } from "../components/button";
import { Input } from "../components/input";
import { Select } from "../components/select";
import { Textarea } from "../components/textarea";
import { Eye, EyeOff } from "../icons/settings";
import { DaysPick, TimePick } from "../scheduled/when";

type Control = { field: OfferField; value: string; onChange: (next: string) => void };

const isWhen = ({ type }: OfferField) => type === "days" || type === "date" || type === "time";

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
            <FieldControl key={field.key} field={field} value={of.value(field)} onChange={(next) => of.set(field, next)} hint={field.hint ? `${id}${field.key}` : undefined} />
          ))}
        </div>
        {fields.map(
          (field) =>
            field.hint && (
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
    default:
      return <Input {...named} value={value} onValueChange={onChange} />;
  }
}
