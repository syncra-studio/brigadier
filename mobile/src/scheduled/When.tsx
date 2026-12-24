// "Every day at 10:00" a row a part, as the desktop's sentence (scheduled/when.tsx): lists for what's picked, iOS's own pickers for a time and a date.
import { DatePicker, Host } from "@expo/ui/swift-ui";
import { datePickerStyle, labelsHidden, tint } from "@expo/ui/swift-ui/modifiers";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { dateOf, DAYS, EVERY, everyOf, MINUTES, MONTH_DAYS, onceAt, SCHEDULE_WORDS as W, timeOf, timeWords, whenEvery } from "../../../app/shared/scheduled";
import type { When } from "../../../app/shared/schedules";
import { haptic } from "../haptics";
import { Card } from "../kit";
import { ListRow } from "../sheets/group";
import { color, fontWeight, radius } from "../theme";
import { Choice } from "./parts";

const OFTEN = EVERY.map((each) => ({ value: each.value, label: each.value === "once" ? "Only once" : `Every ${each.label}` }));

/** `typed`: a wheel still turning, more is likely on its way. */
export function WhenCard({ when, onWhen }: { when: When; onWhen: (when: When, typed?: boolean) => void }) {
  const time = timeOf(when);
  const minute = "minute" in when ? `:${String(when.minute).padStart(2, "0")}` : "";
  const native = (label: string, at: Date, part: "hourAndMinute" | "date", pick: (at: Date) => void) => (
    <ListRow
      title={label}
      end={
        <Host matchContents ignoreSafeArea="all">
          <DatePicker title={label} selection={at} displayedComponents={[part]} onDateChange={pick} modifiers={[datePickerStyle("compact"), labelsHidden(), tint(color.link)]} />
        </Host>
      }
    />
  );
  return (
    <Card>
      <Choice label={W.often} value={everyOf(when)} options={OFTEN} onChange={(next) => onWhen(whenEvery(when, next))} />
      {when.kind === "weekly" ? <Days key="days" value={when.days} onChange={(days) => onWhen({ ...when, days })} /> : null}
      {when.kind === "monthly" ? <Choice key="day" label={W.day} value={String(when.day)} options={MONTH_DAYS} onChange={(day) => onWhen({ ...when, day: Number(day) })} /> : null}
      {when.kind === "once" ? <View key="date">{native(W.date, new Date(when.at), "date", (at) => onWhen(onceAt(dateOf(at.getTime()), time), true))}</View> : null}
      {"minute" in when ? (
        <Choice key="minute" label={W.minute} value={minute} options={[...new Set([...MINUTES, minute])].sort().map((value) => ({ value, label: value }))} onChange={(next) => onWhen({ ...when, minute: Number(next.slice(1)) })} />
      ) : (
        <View key="time">{native(W.time, new Date(`2000-01-01T${time}:00`), "hourAndMinute", (at) => onWhen(when.kind === "once" ? onceAt(dateOf(when.at), timeWords(at.getTime())) : { ...when, time: timeWords(at.getTime()) }, true))}</View>
      )}
    </Card>
  );
}

/** Weekdays, any number of them. */
const Days = ({ value, onChange }: { value: number[]; onChange: (days: number[]) => void }) => (
  <View accessibilityLabel={W.days} style={s.days}>
    {DAYS.map(({ day, letter, name }) => {
      const on = value.includes(day);
      return (
        <Pressable key={day} accessibilityRole="checkbox" accessibilityLabel={name} accessibilityState={{ checked: on }} hitSlop={{ top: 4, bottom: 4 }} onPress={() => (haptic.select(), onChange(on ? value.filter((each) => each !== day) : [...value, day]))} style={[s.day, on && s.dayOn]}>
          <Text style={[s.letter, on && s.letterOn]}>{letter}</Text>
        </Pressable>
      );
    })}
  </View>
);

const s = StyleSheet.create({
  days: { flexDirection: "row", gap: 4, paddingHorizontal: 12, paddingVertical: 8 },
  day: { flex: 1, height: 36, alignItems: "center", justifyContent: "center", borderRadius: radius.capsule },
  dayOn: { backgroundColor: color.fillHover },
  letter: { fontSize: 15, fontWeight: fontWeight.medium, color: color.mutedForeground },
  letterOn: { color: color.foreground },
});
