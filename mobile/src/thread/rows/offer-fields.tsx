// A setup or suggestion card's details, as iOS's own grouped rows: the name at the start, the phone's control for it at the end.
import { DatePicker, Host } from "@expo/ui/swift-ui";
import { datePickerStyle, disabled as off, labelsHidden, tint } from "@expo/ui/swift-ui/modifiers";
import { Fragment } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { OfferField } from "../../../../app/shared/offer";
import { OFFER_WORDS as W, type OfferFields } from "../../../../app/shared/offer-state";
import { DAYS } from "../../../../app/shared/scheduled";
import { haptic } from "../../haptics";
import { Input } from "../../kit";
import { Choice } from "../../settings/parts";
import { color, radius, space, touch } from "../../theme";

export function Fields({ of, locked }: { of: OfferFields; locked: boolean }) {
  return (
    <View>
      {of.asked.map((field) => (
        <Fragment key={field.key}>
          <View style={s.hair} />
          <Field field={field} value={of.value(field)} onChange={(next) => of.set(field, next)} locked={locked} />
        </Fragment>
      ))}
    </View>
  );
}

type Control = { field: OfferField; value: string; onChange: (next: string) => void; locked: boolean };

function Field(props: Control) {
  const { field } = props;
  const name = (
    <View style={s.name}>
      <Text style={s.label}>{field.label}</Text>
      {field.hint ? <Text style={s.hint}>{field.hint}</Text> : null}
    </View>
  );
  // Several lines of words take the whole width, under their name.
  if (field.type === "long") return <View style={s.long}>{name}<Words {...props} /></View>;
  return <View style={s.row}>{name}<FieldControl {...props} /></View>;
}

const two = (n: number) => String(n).padStart(2, "0");
/** "09:30" or "2026-01-31" as the picker's own date and back; what isn't one yet stands as now. */
const picked = (type: "time" | "date", value: string) => {
  const at = new Date(type === "time" ? `2000-01-01T${value}:00` : `${value}T12:00:00`);
  return Number.isNaN(at.getTime()) ? new Date() : at;
};
const written = (type: "time" | "date", at: Date) => (type === "time" ? `${two(at.getHours())}:${two(at.getMinutes())}` : `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`);

function FieldControl(props: Control) {
  const { field, value, onChange, locked } = props;
  const { type } = field;
  if (type === "days") return <Days {...props} />;
  if (type === "choice") return <Choice label={field.label} value={value} options={field.options ?? []} disabled={locked} onChange={onChange} />;
  if (type === "time" || type === "date") {
    return (
      <Host matchContents>
        <DatePicker title={field.label} selection={picked(type, value)} displayedComponents={[type === "time" ? "hourAndMinute" : "date"]} onDateChange={(at) => onChange(written(type, at))} modifiers={[datePickerStyle("compact"), labelsHidden(), tint(color.link), off(locked)]} />
      </Host>
    );
  }
  return <Words {...props} />;
}

function Words({ field, value, onChange, locked }: Control) {
  const long = field.type === "long";
  return (
    <Input
      bare
      label={field.label}
      value={value}
      onChange={onChange}
      secure={field.type === "secret"}
      multiline={long}
      placeholder={field.optional ? W.optional : ""}
      editable={!locked}
      style={long ? undefined : s.words}
      textStyle={long ? s.prose : s.typed}
      {...(field.type === "secret" && { autoCapitalize: "none" as const, autoCorrect: false, textContentType: "oneTimeCode" as const })}
    />
  );
}

function Days({ field, value, onChange, locked }: Control) {
  const on = value.split(",").filter(Boolean);
  return (
    <View style={s.days} accessibilityRole="toolbar" accessibilityLabel={field.label}>
      {DAYS.map((each) => {
        const day = String(each.day);
        const chosen = on.includes(day);
        return (
          <Pressable
            key={day}
            accessibilityRole="button"
            accessibilityLabel={each.name}
            accessibilityState={{ selected: chosen, disabled: locked }}
            disabled={locked}
            hitSlop={{ top: (touch - DAY) / 2, bottom: (touch - DAY) / 2 }}
            onPress={() => (haptic.select(), onChange((chosen ? on.filter((one) => one !== day) : [...on, day]).sort().join(",")))}
            style={[s.day, chosen && { backgroundColor: color.fillActive }]}
          >
            <Text style={[s.dayText, chosen && { color: color.foreground }]}>{each.letter}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const DAY = 30;
const s = StyleSheet.create({
  hair: { height: StyleSheet.hairlineWidth, backgroundColor: color.divider },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space(3), minHeight: touch },
  long: { paddingTop: space(2.5), paddingBottom: space(1) },
  name: { flexShrink: 1 },
  label: { fontSize: 15, lineHeight: 20, color: color.foreground },
  hint: { fontSize: 13, lineHeight: 18, color: color.quietForeground },
  words: { flex: 1, minWidth: "45%" },
  typed: { fontSize: 15, textAlign: "right", color: color.mutedForeground },
  prose: { fontSize: 15, lineHeight: 20, maxHeight: 128, paddingTop: space(1), color: color.mutedForeground },
  days: { flexDirection: "row", gap: space(0.5) },
  day: { width: DAY, height: DAY, borderRadius: radius.capsule, alignItems: "center", justifyContent: "center" },
  dayText: { fontSize: 15, color: color.faintForeground },
});
