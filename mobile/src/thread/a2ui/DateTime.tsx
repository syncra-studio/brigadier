import { DatePicker, Host } from "@expo/ui/swift-ui";
import { datePickerStyle, disabled as off, labelsHidden, tint } from "@expo/ui/swift-ui/modifiers";

import type { dateTime } from "../../../../app/shared/a2ui/date-time";
import { A2UI_WORDS } from "../../../../app/shared/words";
import { DialogButton } from "../../Button";
import { haptic } from "../../haptics";
import { color } from "../../theme";

const pad = (n: number) => String(n).padStart(2, "0");
const dayOf = (at: Date) => `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
const timeOf = (at: Date) => `${pad(at.getHours())}:${pad(at.getMinutes())}`;
/** A time alone is on a day of its own; none when it isn't a real one. */
const moment = (day: string, time: string) => {
  const at = new Date(`${day || "2000-01-01"}T${time}`);
  return Number.isNaN(at.getTime()) ? undefined : at;
};

/** The first value a tap on Choose gives: today and 09:00, or the nearest the limits allow. */
function first({ date, from, to, minDate, maxDate }: ReturnType<typeof dateTime>) {
  const today = dayOf(new Date());
  return {
    date: date || (minDate && today < minDate ? minDate : maxDate && today > maxDate ? maxDate : today),
    time: from && from > "09:00" ? from : to && to < "09:00" ? to : "09:00",
  };
}

/**
 * iOS's own date and time picker. It has no empty state (it would show now, and hand it over unasked), so an empty field
 * is a Choose button first.
 */
export function DateTime({ label, field, disabled, onChange }: { label: string; field: ReturnType<typeof dateTime>; disabled?: boolean; onChange: (value: string) => void }) {
  const { hasDate, hasTime, date, time, from, to, minDate, maxDate, error, pick } = field;
  const value = moment(date, time || "00:00");
  if ((hasDate && !date) || (hasTime && !time) || !value) {
    // Not a real date or time: both start over. Else the shared rule gives the time its day allows.
    const start = first(value ? field : { ...field, date: "" });
    return <DialogButton title={A2UI_WORDS.choose} variant="secondary" disabled={disabled} onPress={() => onChange(pick(!value ? start : hasDate ? { date: start.date } : { time: start.time }))} />;
  }
  const limit = (day: string, at: string, rest: string) => ((hasDate ? day : at) ? moment(hasDate ? day : "", at || rest) : undefined);
  const low = limit(minDate, from, "00:00");
  const high = limit(maxDate, to, "23:59");
  // A value outside its limits is shown as it is, to be put right. SwiftUI crashes on limits the wrong way round.
  const free = error !== undefined || (low && high && low > high);
  return (
    <Host matchContents ignoreSafeArea="all">
      <DatePicker title={label} selection={value} range={free ? undefined : { start: low, end: high }}
        displayedComponents={[...(hasDate ? ["date" as const] : []), ...(hasTime ? ["hourAndMinute" as const] : [])]}
        onDateChange={(at) => {
          const next = pick({ date: dayOf(at), time: timeOf(at) });
          if (next !== pick({ date, time })) (haptic.select(), onChange(next));
        }}
        modifiers={[labelsHidden(), datePickerStyle("compact"), tint(color.link), off(disabled === true)]} />
    </Host>
  );
}
